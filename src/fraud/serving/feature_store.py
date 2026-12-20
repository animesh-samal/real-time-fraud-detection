"""Reads rolling-window buckets from Redis in a single round trip."""

from __future__ import annotations

import time
from collections.abc import Mapping

import redis.asyncio as redis

from fraud.features import GRANULARITIES, ROLES, WINDOWS, bucket_range, redis_key


class FeatureStore:
    def __init__(self, client: redis.Redis):
        self.client = client

    @classmethod
    def from_url(cls, url: str) -> FeatureStore:
        return cls(redis.from_url(url, decode_responses=True, socket_timeout=0.25, socket_connect_timeout=1.0))

    async def fetch(self, tx: Mapping) -> dict[tuple[str, str], list]:
        ts = float(tx["ts"])
        accounts = {"orig": tx["name_orig"], "dest": tx["name_dest"]}
        plan = []
        async with self.client.pipeline(transaction=False) as pipe:
            for role in ROLES:
                for w in WINDOWS:
                    fields = [str(b) for b in bucket_range(ts, w)]
                    pipe.hmget(redis_key(role, accounts[role], w.granularity), fields)
                    plan.append((role, w.name))
            results = await pipe.execute()
        return dict(zip(plan, results, strict=True))

    async def fetch_many(self, txs: list[Mapping]) -> list[dict[tuple[str, str], list]]:
        """Buckets for many events in one round trip: one pipeline, four HMGETs per event."""
        plan = []
        async with self.client.pipeline(transaction=False) as pipe:
            for tx in txs:
                ts = float(tx["ts"])
                accounts = {"orig": tx["name_orig"], "dest": tx["name_dest"]}
                for role in ROLES:
                    for w in WINDOWS:
                        fields = [str(b) for b in bucket_range(ts, w)]
                        pipe.hmget(redis_key(role, accounts[role], w.granularity), fields)
                        plan.append((role, w.name))
            results = await pipe.execute()
        per_event = len(ROLES) * len(WINDOWS)
        return [
            dict(zip(plan[i : i + per_event], results[i : i + per_event], strict=True))
            for i in range(0, len(results), per_event)
        ]

    async def feature_age(self) -> float | None:
        """Seconds since the streaming job last wrote any batch; None if it never has."""
        values = await self.client.mget([f"f:meta:last_batch:{g}" for g in GRANULARITIES])
        stamps = [float(v) for v in values if v is not None]
        return time.time() - max(stamps) if stamps else None

    async def ping(self) -> bool:
        try:
            return bool(await self.client.ping())
        except Exception:
            return False

    async def close(self) -> None:
        await self.client.aclose()
