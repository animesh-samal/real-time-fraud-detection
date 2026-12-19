import asyncio

import fakeredis

from fraud.features import online_features
from fraud.serving.feature_store import FeatureStore
from fraud.streaming.redis_sink import FIELD_TTL, write_buckets


def test_sink_and_store_round_trip():
    server = fakeredis.FakeServer()
    sync = fakeredis.FakeRedis(server=server)
    ts = 1_735_689_600 + 7200.0
    minute, hour = int(ts // 60), int(ts // 3600)
    write_buckets(
        sync,
        [("orig", "C1", minute - 1, 2, 50.0), ("orig", "C1", minute - 30, 1, 25.0), ("orig", "C1", minute, 5, 999.0)],
        "m",
    )
    write_buckets(sync, [("orig", "C1", hour - 1, 4, 100.0), ("dest", "M9", hour - 2, 7, 70.0)], "h")
    assert 0 < sync.httl("f:orig:C1:m", str(minute - 1))[0] <= FIELD_TTL["m"]

    store = FeatureStore(fakeredis.FakeAsyncRedis(server=server, decode_responses=True))
    tx = {
        "tx_id": "t",
        "ts": ts,
        "type": "TRANSFER",
        "amount": 10.0,
        "name_orig": "C1",
        "name_dest": "M9",
        "old_balance_orig": 0.0,
        "new_balance_orig": 0.0,
        "old_balance_dest": 0.0,
        "new_balance_dest": 0.0,
    }
    feats = online_features(tx, asyncio.run(store.fetch(tx)))
    assert feats["orig_cnt_1h"] == 3 and feats["orig_sum_1h"] == 75.0  # open minute excluded
    assert feats["orig_cnt_24h"] == 4 and feats["dest_cnt_24h"] == 7


def test_sink_skips_incomplete_rows():
    client = fakeredis.FakeRedis()
    rows = [("orig", None, 5, 1, 1.0), ("orig", "C1", None, 1, 1.0), ("orig", "C1", 7, 2, None)]
    assert write_buckets(client, rows, "m") == 1
    assert client.hgetall("f:orig:C1:m") == {b"7": b"2:0.00"}


def test_heartbeat_gives_feature_age():
    import time

    from fraud.streaming.redis_sink import mark_batch

    server = fakeredis.FakeServer()
    store = FeatureStore(fakeredis.FakeAsyncRedis(server=server, decode_responses=True))
    assert asyncio.run(store.feature_age()) is None  # the job has never run
    sync = fakeredis.FakeRedis(server=server)
    mark_batch(sync, "m", now=time.time() - 90)
    mark_batch(sync, "h", now=time.time() - 30)
    assert 29 < asyncio.run(store.feature_age()) < 35  # the most recent of the two queries
