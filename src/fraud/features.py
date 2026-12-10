"""Feature definitions shared by offline training and online scoring.

Rolling features are built from time buckets. The streaming job writes per-account
bucket aggregates (count, sum of amount) to Redis; the scoring service folds them
into windows at request time. Training computes the same windows offline with a
vectorised implementation of the same rule, so both paths see identical values.

Point-in-time rule: an event at time ``t`` only sees buckets that closed at or
before ``t`` and started inside the window. The event itself, and anything in the
still-open bucket, is never included. This prevents label leakage in training and
tolerates streaming lag of up to one bucket online.
"""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass

import numpy as np
import pandas as pd

TX_TYPES = ("PAYMENT", "TRANSFER", "CASH_OUT", "DEBIT", "CASH_IN")
TX_TYPE_CODE = {name: i for i, name in enumerate(TX_TYPES)}


@dataclass(frozen=True)
class Window:
    name: str
    seconds: int
    bucket_seconds: int
    granularity: str  # Redis hash suffix holding buckets of this size


WINDOWS = (
    Window("1h", 3600, 60, "m"),
    Window("24h", 86400, 3600, "h"),
)
GRANULARITIES = {"m": 60, "h": 3600}
ROLES = ("orig", "dest")

EVENT_FEATURES = [
    "amount",
    "log_amount",
    "type_code",
    "hour_of_day",
    "old_balance_orig",
    "new_balance_orig",
    "old_balance_dest",
    "new_balance_dest",
    "orig_balance_error",
    "dest_balance_error",
    "drains_account",
]
ROLLING_FEATURES = [f"{role}_{stat}_{w.name}" for role in ROLES for w in WINDOWS for stat in ("cnt", "sum")]
DERIVED_FEATURES = ["orig_avg_24h", "amount_to_avg_24h"]
FEATURE_NAMES = EVENT_FEATURES + ROLLING_FEATURES + DERIVED_FEATURES


def redis_key(role: str, account: str, granularity: str) -> str:
    return f"f:{role}:{account}:{granularity}"


def bucket_range(ts: float, window: Window) -> range:
    """Bucket indices visible to an event at ``ts`` for ``window``."""
    b = window.bucket_seconds
    hi = math.floor(ts / b) - 1
    lo = math.ceil((ts - window.seconds) / b)
    return range(lo, hi + 1)


# ---------------------------------------------------------------- online path


def event_features(tx: Mapping) -> dict[str, float]:
    amount = float(tx["amount"])
    obo, nbo = float(tx["old_balance_orig"]), float(tx["new_balance_orig"])
    obd, nbd = float(tx["old_balance_dest"]), float(tx["new_balance_dest"])
    return {
        "amount": amount,
        "log_amount": math.log1p(max(amount, 0.0)),
        "type_code": float(TX_TYPE_CODE.get(tx["type"], -1)),
        "hour_of_day": float(int(float(tx["ts"]) // 3600) % 24),
        "old_balance_orig": obo,
        "new_balance_orig": nbo,
        "old_balance_dest": obd,
        "new_balance_dest": nbd,
        "orig_balance_error": obo - amount - nbo,
        "dest_balance_error": obd + amount - nbd,
        "drains_account": float(obo > 0 and amount >= obo),
    }


def parse_bucket(value) -> tuple[float, float]:
    if value is None:
        return 0.0, 0.0
    if isinstance(value, bytes):
        value = value.decode()
    cnt, total = value.split(":")
    return float(cnt), float(total)


def window_aggregates(
    values: Sequence,
) -> tuple[float, float]:
    cnt = total = 0.0
    for v in values:
        c, s = parse_bucket(v)
        cnt += c
        total += s
    return cnt, total


def derived_features(feats: dict[str, float]) -> dict[str, float]:
    cnt, total = feats["orig_cnt_24h"], feats["orig_sum_24h"]
    avg = total / cnt if cnt > 0 else 0.0
    feats["orig_avg_24h"] = avg
    feats["amount_to_avg_24h"] = feats["amount"] / (avg + 1.0)
    return feats


def online_features(tx: Mapping, bucket_values: Mapping[tuple[str, str], Sequence]) -> dict[str, float]:
    """Build the full feature dict from an event and fetched bucket values.

    ``bucket_values[(role, window_name)]`` holds the raw Redis values for the
    buckets in ``bucket_range(ts, window)``, in any order, with ``None`` for misses.
    """
    feats = event_features(tx)
    for role in ROLES:
        for w in WINDOWS:
            cnt, total = window_aggregates(bucket_values.get((role, w.name), ()))
            feats[f"{role}_cnt_{w.name}"] = cnt
            feats[f"{role}_sum_{w.name}"] = total
    return derived_features(feats)


def to_vector(feats: Mapping[str, float], names: Sequence[str] = FEATURE_NAMES) -> np.ndarray:
    return np.array([[feats[n] for n in names]], dtype=np.float64)


# --------------------------------------------------------------- offline path


def _rolling(keys: np.ndarray, ts: np.ndarray, amount: np.ndarray, window: Window) -> tuple[np.ndarray, np.ndarray]:
    """Vectorised point-in-time window count and sum per key.

    Builds a bucket table sorted by (key, bucket), then answers every event with two
    binary searches against prefix sums. O(n log n), no Python loop over rows.
    """
    b = window.bucket_seconds
    bucket = np.floor(ts / b).astype(np.int64)
    base = bucket.min()
    rel = bucket - base
    span = int(rel.max()) + window.seconds // b + 3
    comp = keys.astype(np.int64) * span + rel

    table = pd.DataFrame({"comp": comp, "amount": amount}).groupby("comp", sort=True)["amount"].agg(["count", "sum"])
    t_comp = table.index.to_numpy()
    c_cum = np.concatenate([[0.0], np.cumsum(table["count"].to_numpy(dtype=np.float64))])
    s_cum = np.concatenate([[0.0], np.cumsum(table["sum"].to_numpy(dtype=np.float64))])

    hi = np.floor(ts / b).astype(np.int64) - 1 - base
    lo = np.ceil((ts - window.seconds) / b).astype(np.int64) - base
    k = keys.astype(np.int64) * span
    i_hi = np.searchsorted(t_comp, k + hi, side="right")
    i_lo = np.searchsorted(t_comp, k + lo, side="left")
    i_lo = np.minimum(i_lo, i_hi)
    return c_cum[i_hi] - c_cum[i_lo], s_cum[i_hi] - s_cum[i_lo]


def offline_features(df: pd.DataFrame) -> pd.DataFrame:
    """Point-in-time-correct feature matrix for a transaction frame."""
    amount = df["amount"].to_numpy(dtype=np.float64)
    ts = df["ts"].to_numpy(dtype=np.float64)
    obo = df["old_balance_orig"].to_numpy(dtype=np.float64)
    nbo = df["new_balance_orig"].to_numpy(dtype=np.float64)
    obd = df["old_balance_dest"].to_numpy(dtype=np.float64)
    nbd = df["new_balance_dest"].to_numpy(dtype=np.float64)

    out = pd.DataFrame(index=df.index)
    out["amount"] = amount
    out["log_amount"] = np.log1p(np.maximum(amount, 0.0))
    out["type_code"] = df["type"].map(TX_TYPE_CODE).fillna(-1).astype(np.float64).to_numpy()
    out["hour_of_day"] = (np.floor(ts / 3600).astype(np.int64) % 24).astype(np.float64)
    out["old_balance_orig"] = obo
    out["new_balance_orig"] = nbo
    out["old_balance_dest"] = obd
    out["new_balance_dest"] = nbd
    out["orig_balance_error"] = obo - amount - nbo
    out["dest_balance_error"] = obd + amount - nbd
    out["drains_account"] = ((obo > 0) & (amount >= obo)).astype(np.float64)

    # The same account can appear as payer and payee; roles are tracked separately,
    # matching the separate Redis keys written by the streaming job.
    for role, col in (("orig", "name_orig"), ("dest", "name_dest")):
        keys = pd.factorize(df[col])[0]
        for w in WINDOWS:
            cnt, total = _rolling(keys, ts, amount, w)
            out[f"{role}_cnt_{w.name}"] = cnt
            out[f"{role}_sum_{w.name}"] = total

    cnt = out["orig_cnt_24h"].to_numpy()
    avg = np.divide(out["orig_sum_24h"].to_numpy(), cnt, out=np.zeros_like(cnt), where=cnt > 0)
    out["orig_avg_24h"] = avg
    out["amount_to_avg_24h"] = amount / (avg + 1.0)
    return out[FEATURE_NAMES]
