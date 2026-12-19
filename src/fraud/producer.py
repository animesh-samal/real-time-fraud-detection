"""Replay transactions into Kafka in event-time order at a controlled rate."""

from __future__ import annotations

import argparse
import json
import logging
import os
import signal
import threading
import time

from confluent_kafka import Producer
from prometheus_client import Counter, Gauge, start_http_server

from fraud import paysim

log = logging.getLogger("producer")
PRODUCED = Counter("producer_events_total", "Transactions produced to Kafka")
ERRORS = Counter("producer_errors_total", "Delivery failures")
EVENT_TIME = Gauge("producer_event_time_seconds", "Event time of the last produced transaction")


def _on_delivery(err, _msg) -> None:
    if err is not None:
        ERRORS.inc()
        log.warning("delivery failed: %s", err)


def run(
    df, bootstrap: str, topic: str, rate: float, loop: bool, wallclock: bool, stop: threading.Event | None = None
) -> int:
    """Replay ``df`` into Kafka. Returns the number of messages produced.

    ``stop`` (set on SIGTERM) ends the replay early; queued messages are flushed either way.
    """
    if stop is None:
        stop = threading.Event()
    producer = Producer(
        {
            "bootstrap.servers": bootstrap,
            "linger.ms": 5,
            "compression.type": "lz4",
            "acks": "1",
            "queue.buffering.max.messages": 500_000,
        }
    )
    records = df.to_dict("records")
    log.info("replaying %d transactions to %s at %s ev/s", len(records), topic, rate or "max")
    epoch = sent = 0
    try:
        while not stop.is_set():
            sent += _replay_once(producer, records, topic, rate, wallclock, epoch, stop)
            epoch += 1
            if not loop:
                break
    finally:
        producer.flush(10)
    log.info("produced %d messages", sent)
    return sent


def _replay_once(producer, records, topic: str, rate: float, wallclock: bool, epoch: int, stop) -> int:
    start = time.perf_counter()
    n = 0
    for i, rec in enumerate(records):
        if stop.is_set():
            break
        rec = {**rec, "tx_id": f"{rec['tx_id']}-{epoch}"}
        if wallclock:
            # Replaying a month of history in minutes would pile every account's
            # transactions into the same hour and inflate velocity features. Scope
            # account ids to one simulated day per replay pass so each account's
            # history stays about as long as it was in the data, then stamp with
            # send time so online windows line up with real time.
            day = int(rec["ts"] // 86400)
            rec["name_orig"] = f"{rec['name_orig']}.{epoch}.{day}"
            rec["name_dest"] = f"{rec['name_dest']}.{epoch}.{day}"
            rec["ts"] = time.time()
        producer.produce(topic, key=rec["name_orig"], value=json.dumps(rec), on_delivery=_on_delivery)
        PRODUCED.inc()
        n += 1
        if i % 1000 == 0:
            producer.poll(0)
            EVENT_TIME.set(rec["ts"])
        if rate > 0:
            ahead = (i + 1) / rate - (time.perf_counter() - start)
            if ahead > 0:
                stop.wait(ahead)  # an interruptible sleep: SIGTERM ends it at once
    return n


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--data", default=os.getenv("DATA_PATH"), help="PaySim CSV or parquet. Omit to generate.")
    p.add_argument("--rows", type=int, default=int(os.getenv("ROWS", "200000")))
    p.add_argument("--seed", type=int, default=int(os.getenv("SEED", "7")))
    p.add_argument("--bootstrap", default=os.getenv("KAFKA_BOOTSTRAP", "localhost:19092"))
    p.add_argument("--topic", default=os.getenv("KAFKA_TOPIC", "transactions"))
    p.add_argument("--rate", type=float, default=float(os.getenv("RATE", "500")), help="Events per second, 0 = max.")
    p.add_argument("--loop", action="store_true", default=os.getenv("LOOP", "false").lower() == "true")
    p.add_argument(
        "--time-mode",
        choices=["wallclock", "event"],
        default=os.getenv("TIME_MODE", "wallclock"),
        help="wallclock re-stamps events at send time; event keeps the dataset timestamps.",
    )
    p.add_argument("--metrics-port", type=int, default=int(os.getenv("METRICS_PORT", "8001")))
    a = p.parse_args()

    start_http_server(a.metrics_port)
    df = paysim.load(a.data) if a.data else paysim.generate(a.rows, seed=a.seed)
    stop = threading.Event()
    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, lambda *_: stop.set())
    run(df, a.bootstrap, a.topic, a.rate, a.loop, a.time_mode == "wallclock", stop)


if __name__ == "__main__":
    main()
