from collections import defaultdict

import numpy as np
import pytest

from fraud.features import (
    FEATURE_NAMES,
    ROLES,
    WINDOWS,
    Window,
    bucket_range,
    offline_features,
    online_features,
)


def build_store(df):
    """Simulate a fully caught-up Redis: bucket aggregates over every event."""
    store = defaultdict(lambda: defaultdict(lambda: [0, 0.0]))
    for role, col in (("orig", "name_orig"), ("dest", "name_dest")):
        for w in WINDOWS:
            b = np.floor(df["ts"].to_numpy() / w.bucket_seconds).astype(int)
            for acct, bucket, amt in zip(df[col], b, df["amount"], strict=True):
                cell = store[(role, acct, w.name)][bucket]
                cell[0] += 1
                cell[1] += amt
    return store


def fetch(store, tx):
    out = {}
    accounts = {"orig": tx["name_orig"], "dest": tx["name_dest"]}
    for role in ROLES:
        for w in WINDOWS:
            buckets = store.get((role, accounts[role], w.name), {})
            out[(role, w.name)] = [
                f"{buckets[b][0]}:{buckets[b][1]}" if b in buckets else None for b in bucket_range(tx["ts"], w)
            ]
    return out


def test_offline_matches_online(small_df):
    offline = offline_features(small_df)
    store = build_store(small_df)
    rng = np.random.default_rng(0)
    # Bias the sample toward events with history so the check is meaningful.
    busy = offline.index[offline["orig_cnt_24h"] > 0].to_numpy()
    idx = np.concatenate([rng.choice(len(small_df), 300, replace=False), rng.choice(busy, 300, replace=False)])
    for i in idx:
        tx = small_df.iloc[i].to_dict()
        online = online_features(tx, fetch(store, tx))
        np.testing.assert_allclose(
            [online[n] for n in FEATURE_NAMES], offline.iloc[i].to_numpy(), rtol=1e-9, atol=1e-4, err_msg=f"row {i}"
        )
    assert offline["orig_cnt_1h"].sum() > 0 and offline["dest_cnt_24h"].sum() > 0


def test_current_and_future_events_excluded():
    import pandas as pd

    base = 1_735_689_600
    df = pd.DataFrame(
        {
            "ts": [base + 10, base + 70, base + 75, base + 200],
            "type": ["TRANSFER"] * 4,
            "amount": [100.0, 200.0, 300.0, 400.0],
            "name_orig": ["A"] * 4,
            "name_dest": ["B", "C", "D", "E"],
            "old_balance_orig": [0.0] * 4,
            "new_balance_orig": [0.0] * 4,
            "old_balance_dest": [0.0] * 4,
            "new_balance_dest": [0.0] * 4,
        }
    )
    f = offline_features(df)
    # Event 1 (t=70) sees bucket [0,60) only after it closes: includes event 0.
    # Event 2 (t=75) shares bucket [60,120) with event 1, which is still open: excluded.
    # Event 3 (t=200) sees buckets up to [120,180): events 0, 1, 2.
    assert f["orig_cnt_1h"].tolist() == [0, 1, 1, 3]
    assert f["orig_sum_1h"].tolist() == [0, 100, 100, 600]


@pytest.mark.parametrize("ts", [0.0, 59.9, 60.0, 3599.0, 3600.0, 86_399.5])
def test_bucket_range_bounds(ts):
    for w in (Window("1h", 3600, 60, "m"), Window("24h", 86400, 3600, "h")):
        r = bucket_range(ts, w)
        assert all((b + 1) * w.bucket_seconds <= ts for b in r)
        assert all(b * w.bucket_seconds >= ts - w.seconds for b in r)
        assert len(r) <= w.seconds // w.bucket_seconds
