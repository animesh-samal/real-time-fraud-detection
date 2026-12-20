"""Spark path parity: the streaming job's aggregates, read back through Redis, must equal
the offline training features. Runs the job's own transformations on a batch DataFrame.

Needs pyspark and Java; skipped otherwise. CI runs it in its own job.
"""

import asyncio
import json

import fakeredis
import numpy as np
import pytest

pyspark = pytest.importorskip("pyspark")

from fraud import paysim  # noqa: E402
from fraud.features import FEATURE_NAMES, WINDOWS, offline_features, online_features  # noqa: E402
from fraud.serving.feature_store import FeatureStore  # noqa: E402
from fraud.streaming.feature_job import bucket_aggregates, parse_transactions  # noqa: E402
from fraud.streaming.redis_sink import write_buckets  # noqa: E402


@pytest.fixture(scope="module")
def spark():
    from pyspark.sql import SparkSession

    session = (
        SparkSession.builder.master("local[1]")
        .appName("fraud-test")
        .config("spark.sql.shuffle.partitions", "1")
        .config("spark.ui.enabled", "false")
        .config("spark.sql.session.timeZone", "UTC")
        .getOrCreate()
    )
    yield session
    session.stop()


def test_spark_aggregates_match_offline_features(spark):
    df = paysim.generate(n=4_000, n_steps=30, fraud_rate=0.01, seed=9)
    values = [
        (json.dumps(r).encode(),)
        for r in df[["tx_id", "ts", "type", "amount", "name_orig", "name_dest"]].to_dict("records")
    ]
    values += [(b"not json",), (b'{"tx_id": "no-account", "ts": 1735689700.0, "amount": 5.0}',)]
    raw = spark.createDataFrame(values, "value binary")

    events = parse_transactions(raw)
    assert events.count() == 2 * len(df)  # malformed messages are dropped, each tx yields orig + dest

    server = fakeredis.FakeServer()
    sync = fakeredis.FakeRedis(server=server)
    for w in WINDOWS:
        rows = bucket_aggregates(events, w.bucket_seconds).collect()
        write_buckets(sync, ((r.role, r.account, r.bucket, r.cnt, r.total) for r in rows), w.granularity)

    store = FeatureStore(fakeredis.FakeAsyncRedis(server=server, decode_responses=True))
    offline = offline_features(df)
    sample = df.sample(300, random_state=1)

    async def online(tx):
        return online_features(tx, await store.fetch(tx))

    async def all_online():
        return [await online(tx) for tx in sample.to_dict("records")]

    got = asyncio.run(all_online())
    for (idx, _), feats in zip(sample.iterrows(), got, strict=True):
        np.testing.assert_allclose(
            [feats[n] for n in FEATURE_NAMES], offline.loc[idx, FEATURE_NAMES].to_numpy(), rtol=1e-6, atol=0.01
        )
    # The windows are not trivially empty.
    assert offline.loc[sample.index, "orig_cnt_24h"].sum() > 0
