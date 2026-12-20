"""Writes bucket aggregates to Redis. Kept free of Spark imports so it is unit-testable."""

from __future__ import annotations

import time
from collections.abc import Iterable

from fraud.features import GRANULARITIES, WINDOWS, redis_key

# Keep each bucket a little longer than the widest window that reads it.
FIELD_TTL = {w.granularity: w.seconds + 2 * w.bucket_seconds for w in WINDOWS}


def write_buckets(client, rows: Iterable[tuple], granularity: str, batch_size: int = 1000) -> int:
    """Upsert ``(role, account, bucket, cnt, total)`` rows as hash fields ``bucket -> "cnt:total"``.

    Streaming aggregation runs in update mode, so each row carries the bucket's full
    current value and an overwrite is idempotent on replay. Fields expire individually
    (Redis 7.4+ HEXPIRE) so hot accounts do not accumulate stale buckets.
    """
    assert granularity in GRANULARITIES
    ttl = FIELD_TTL[granularity]
    pipe = client.pipeline(transaction=False)
    n = 0
    for role, account, bucket, cnt, total in rows:
        if account is None or bucket is None or cnt is None:
            continue  # defensive: the job filters malformed events, but never fail a batch on one
        total = 0.0 if total is None else total
        key = redis_key(role, account, granularity)
        field = str(int(bucket))
        pipe.hset(key, field, f"{int(cnt)}:{float(total):.2f}")
        pipe.hexpire(key, ttl, field)
        pipe.expire(key, ttl)
        n += 1
        if n % batch_size == 0:
            pipe.execute()
    pipe.execute()
    return n


def heartbeat_key(granularity: str) -> str:
    return f"f:meta:last_batch:{granularity}"


def mark_batch(client, granularity: str, now: float | None = None) -> None:
    """Record when the streaming job last finished writing a micro-batch for ``granularity``.

    The scoring service turns this into a feature-freshness metric, so a stopped Spark job
    (which would otherwise leave every account looking brand new) raises an alert.
    """
    client.set(heartbeat_key(granularity), f"{time.time() if now is None else now:.3f}")
