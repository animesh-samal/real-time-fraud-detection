"""Bridge from Kafka to the scoring API: consumes transactions, scores them, publishes results."""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import os

import httpx
from confluent_kafka import Consumer, Producer
from prometheus_client import Counter, start_http_server

log = logging.getLogger("scorer-bridge")
CONSUMED = Counter("bridge_events_total", "Transactions consumed and sent for scoring", ["status"])


async def score_batch(client: httpx.AsyncClient, url: str, events: list[dict], sem: asyncio.Semaphore) -> list[dict]:
    async def one(ev: dict) -> dict | None:
        async with sem:
            try:
                r = await client.post(url, json=ev)
                r.raise_for_status()
                CONSUMED.labels(status="ok").inc()
                return {**r.json(), "label": ev.get("is_fraud")}
            except Exception as exc:
                CONSUMED.labels(status="error").inc()
                log.debug("score failed for %s: %s", ev.get("tx_id"), exc)
                return None

    return [r for r in await asyncio.gather(*(one(e) for e in events)) if r is not None]


def decode(msgs) -> list[dict]:
    """Parse Kafka messages into events, skipping errors and malformed payloads."""
    events = []
    for msg in msgs:
        if msg.error() is not None:
            continue
        try:
            ev = json.loads(msg.value())
        except (TypeError, ValueError):
            ev = None
        if not isinstance(ev, dict):
            CONSUMED.labels(status="bad_message").inc()
            log.warning("skipping malformed message at offset %s", msg.offset())
            continue
        events.append(ev)
    return events


async def run(a) -> None:
    consumer = Consumer(
        {
            "bootstrap.servers": a.bootstrap,
            "group.id": a.group,
            "auto.offset.reset": "latest",
            "enable.auto.commit": True,
        }
    )
    consumer.subscribe([a.topic])
    producer = Producer({"bootstrap.servers": a.bootstrap, "linger.ms": 5})
    sem = asyncio.Semaphore(a.concurrency)
    limits = httpx.Limits(max_connections=a.concurrency, max_keepalive_connections=a.concurrency)
    try:
        async with httpx.AsyncClient(timeout=2.0, limits=limits) as client:
            while True:
                msgs = await asyncio.to_thread(consumer.consume, 500, 0.5)
                events = decode(msgs)
                if not events:
                    continue
                for res in await score_batch(client, a.url, events, sem):
                    producer.produce(a.out_topic, key=res["tx_id"], value=json.dumps(res))
                producer.poll(0)
    finally:
        producer.flush(5)
        consumer.close()


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--bootstrap", default=os.getenv("KAFKA_BOOTSTRAP", "localhost:19092"))
    p.add_argument("--topic", default=os.getenv("KAFKA_TOPIC", "transactions"))
    p.add_argument("--out-topic", default=os.getenv("SCORES_TOPIC", "scores"))
    p.add_argument("--group", default=os.getenv("KAFKA_GROUP", "scorer-bridge"))
    p.add_argument("--url", default=os.getenv("SCORING_URL", "http://localhost:8000/score"))
    p.add_argument("--concurrency", type=int, default=int(os.getenv("CONCURRENCY", "64")))
    p.add_argument("--metrics-port", type=int, default=int(os.getenv("METRICS_PORT", "8002")))
    a = p.parse_args()
    start_http_server(a.metrics_port)
    asyncio.run(run(a))


if __name__ == "__main__":
    main()
