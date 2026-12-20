"""Bridge from Kafka to the scoring API: consumes transactions, scores them, publishes results.

Delivery is at-least-once: offsets are committed after each batch is scored and published.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import os
import signal

import httpx
from confluent_kafka import Consumer, KafkaError, KafkaException, Producer
from prometheus_client import Counter, start_http_server

log = logging.getLogger("scorer-bridge")
CONSUMED = Counter("bridge_events_total", "Transactions consumed and sent for scoring", ["status"])
OUTCOMES = Counter(
    "bridge_outcomes_total",
    "Champion decisions against ground-truth labels, for events that carry one (labelled replay)",
    ["model_version", "decision", "label"],
)


def record_outcome(result: dict, label) -> None:
    """Count one confusion-matrix cell. Live traffic has no label yet; replayed data does."""
    if label is None or "is_fraud" not in result:
        return
    try:
        is_fraud = bool(int(label))
    except (TypeError, ValueError):
        return
    OUTCOMES.labels(
        model_version=str(result.get("model_version", "unknown")),
        decision="fraud" if result["is_fraud"] else "legit",
        label="fraud" if is_fraud else "legit",
    ).inc()


async def score_batch(
    client: httpx.AsyncClient,
    url: str,
    events: list[dict],
    sem: asyncio.Semaphore,
    retries: int = 2,
    backoff: float = 0.05,
) -> list[dict]:
    """Score events concurrently. Transient failures (5xx, timeouts) are retried with backoff."""

    async def one(ev: dict) -> dict | None:
        async with sem:
            for attempt in range(retries + 1):
                try:
                    r = await client.post(url, json=ev)
                    if r.status_code >= 500 and attempt < retries:
                        raise httpx.HTTPStatusError("retryable", request=r.request, response=r)
                    r.raise_for_status()
                    CONSUMED.labels(status="ok").inc()
                    result = r.json()
                    record_outcome(result, ev.get("is_fraud"))
                    return {**result, "label": ev.get("is_fraud")}
                except (httpx.TransportError, httpx.HTTPStatusError) as exc:
                    retryable = isinstance(exc, httpx.TransportError) or exc.response.status_code >= 500
                    if retryable and attempt < retries:
                        await asyncio.sleep(backoff * 2**attempt)
                        continue
                    CONSUMED.labels(status="error").inc()
                    log.debug("score failed for %s: %s", ev.get("tx_id"), exc)
                    return None
                except Exception as exc:  # e.g. a 200 with a body that is not JSON: skip, never stall
                    CONSUMED.labels(status="error").inc()
                    log.warning("unexpected scoring failure for %s: %s", ev.get("tx_id"), exc)
                    return None
            return None

    return [r for r in await asyncio.gather(*(one(e) for e in events)) if r is not None]


async def score_chunks(
    client: httpx.AsyncClient,
    url: str,
    events: list[dict],
    sem: asyncio.Semaphore,
    batch_size: int,
    retries: int = 2,
    backoff: float = 0.05,
) -> list[dict]:
    """Score events through ``/score/batch`` in chunks of ``batch_size``.

    A chunk the API rejects as invalid (422) is re-sent one event at a time, so one bad
    event costs only itself. Transient failures are retried like single requests.
    """
    batch_url = url.rstrip("/") + "/batch"

    async def chunk(evs: list[dict]) -> list[dict]:
        async with sem:
            for attempt in range(retries + 1):
                try:
                    r = await client.post(batch_url, json={"transactions": evs})
                    if r.status_code == 422:
                        break
                    if r.status_code >= 500 and attempt < retries:
                        await asyncio.sleep(backoff * 2**attempt)
                        continue
                    r.raise_for_status()
                    # Pair every result before counting any, so a malformed response that
                    # falls back to per-event scoring is not counted twice.
                    pairs = list(zip(evs, r.json()["results"], strict=True))
                    out = []
                    for ev, result in pairs:
                        record_outcome(result, ev.get("is_fraud"))
                        out.append({**result, "label": ev.get("is_fraud")})
                    CONSUMED.labels(status="ok").inc(len(out))
                    return out
                except httpx.TransportError as exc:
                    if attempt < retries:
                        await asyncio.sleep(backoff * 2**attempt)
                        continue
                    log.debug("batch of %d failed: %s", len(evs), exc)
                except Exception as exc:
                    log.warning("batch of %d failed: %s", len(evs), exc)
                    break
        # Invalid or failed: fall back to per-event scoring, which isolates the bad events.
        return await score_batch(client, url, evs, sem, retries=0, backoff=backoff)

    chunks = [events[i : i + batch_size] for i in range(0, len(events), batch_size)]
    return [r for part in await asyncio.gather(*(chunk(c) for c in chunks)) for r in part]


async def process(
    msgs, consumer, producer, client: httpx.AsyncClient, url: str, out_topic: str, sem, batch_size: int = 1
) -> int:
    """Score one polled batch, publish the results, then commit the batch's offsets.

    Offsets are committed only after results are handed to the producer and flushed, so a
    crash replays the batch rather than losing it (at-least-once). Downstream consumers of
    the scores topic deduplicate on ``tx_id``.
    """
    if not msgs:
        return 0
    events = decode(msgs)
    if batch_size > 1:
        results = await score_chunks(client, url, events, sem, batch_size)
    else:
        results = await score_batch(client, url, events, sem)
    for res in results:
        producer.produce(out_topic, key=res["tx_id"], value=json.dumps(res))
    await asyncio.to_thread(producer.flush, 10)
    await asyncio.to_thread(commit, consumer)
    return len(results)


def commit(consumer) -> None:
    """Synchronous commit of the consumed positions. Nothing new to commit is not an error."""
    try:
        consumer.commit(asynchronous=False)
    except KafkaException as exc:
        if exc.args and exc.args[0].code() == KafkaError._NO_OFFSET:
            return
        raise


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


async def consume_loop(
    consumer, producer, client, url: str, out_topic: str, sem, stop: asyncio.Event, batch_size: int = 1
) -> int:
    """Poll, score and commit until ``stop`` is set. The batch in flight always finishes."""
    batches = 0
    while not stop.is_set():
        msgs = await asyncio.to_thread(consumer.consume, 500, 0.5)
        await process(msgs, consumer, producer, client, url, out_topic, sem, batch_size)
        batches += 1
    return batches


async def run(a) -> None:
    consumer = Consumer(
        {
            "bootstrap.servers": a.bootstrap,
            "group.id": a.group,
            "auto.offset.reset": "latest",
            "enable.auto.commit": False,
        }
    )
    consumer.subscribe([a.topic])
    producer = Producer({"bootstrap.servers": a.bootstrap, "linger.ms": 5})
    sem = asyncio.Semaphore(a.concurrency)
    limits = httpx.Limits(max_connections=a.concurrency, max_keepalive_connections=a.concurrency)
    api_key = os.getenv("SCORING_API_KEY")
    headers = {"Authorization": f"Bearer {api_key}"} if api_key else None
    # Kubernetes stops a pod with SIGTERM. Finish the current batch, commit, then leave the
    # group cleanly so its partitions are reassigned at once instead of after a session timeout.
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGTERM, signal.SIGINT):
        loop.add_signal_handler(sig, stop.set)
    try:
        async with httpx.AsyncClient(timeout=2.0, limits=limits, headers=headers) as client:
            await consume_loop(consumer, producer, client, a.url, a.out_topic, sem, stop, a.batch_size)
    finally:
        producer.flush(5)
        consumer.close()
        log.info("bridge stopped")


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
    p.add_argument(
        "--batch-size",
        type=int,
        default=int(os.getenv("SCORING_BATCH_SIZE", "100")),
        help="Events per /score/batch call; 1 sends one request per event.",
    )
    p.add_argument("--metrics-port", type=int, default=int(os.getenv("METRICS_PORT", "8002")))
    a = p.parse_args()
    start_http_server(a.metrics_port)
    asyncio.run(run(a))


if __name__ == "__main__":
    main()
