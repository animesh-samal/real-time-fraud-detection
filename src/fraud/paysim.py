"""PaySim data: loader for the public CSV and a synthetic generator with the same schema.

The public PaySim dataset (6.3M rows, 30 days of hourly steps) can be used directly
with ``load_paysim``. ``generate`` produces a PaySim-like stream for local runs and CI:
same columns and type mix, heavy class imbalance, and the fraud patterns PaySim models
(account takeover, transfer-then-cash-out through mule accounts), plus label noise so
the problem is not trivially separable.
"""

from __future__ import annotations

import argparse
from pathlib import Path

import numpy as np
import pandas as pd

BASE_TS = 1_735_689_600  # 2025-01-01T00:00:00Z; PaySim step 1 starts here.
COLUMNS = [
    "tx_id",
    "ts",
    "step",
    "type",
    "amount",
    "name_orig",
    "old_balance_orig",
    "new_balance_orig",
    "name_dest",
    "old_balance_dest",
    "new_balance_dest",
    "is_fraud",
]
PAYSIM_RENAME = {
    "nameOrig": "name_orig",
    "oldbalanceOrg": "old_balance_orig",
    "newbalanceOrig": "new_balance_orig",
    "nameDest": "name_dest",
    "oldbalanceDest": "old_balance_dest",
    "newbalanceDest": "new_balance_dest",
    "isFraud": "is_fraud",
}


def _finalise(df: pd.DataFrame) -> pd.DataFrame:
    df = df.sort_values("ts", kind="stable").reset_index(drop=True)
    df["tx_id"] = [f"tx{i:09d}" for i in range(len(df))]
    df["is_fraud"] = df["is_fraud"].astype(np.int8)
    return df[COLUMNS]


def load_paysim(path: str | Path, seed: int = 7) -> pd.DataFrame:
    """Load the public PaySim CSV and assign second-level timestamps inside each step."""
    df = pd.read_csv(path).rename(columns=PAYSIM_RENAME)
    rng = np.random.default_rng(seed)
    df["ts"] = BASE_TS + (df["step"].to_numpy() - 1) * 3600 + rng.uniform(0, 3600, len(df))
    return _finalise(df)


def load(path: str | Path) -> pd.DataFrame:
    """Load a public PaySim CSV, or a CSV or parquet file already in this project's schema."""
    path = Path(path)
    if path.suffix == ".parquet":
        return validate(pd.read_parquet(path), str(path))
    head = pd.read_csv(path, nrows=1)
    if "nameOrig" in head.columns:
        return load_paysim(path)
    return validate(pd.read_csv(path), str(path))


def validate(df: pd.DataFrame, source: str = "data") -> pd.DataFrame:
    """Fail early, with a readable message, on data the pipeline cannot use."""
    missing = [c for c in COLUMNS if c not in df.columns]
    if missing:
        raise ValueError(f"{source} is missing columns {missing}; expected PaySim's CSV or {COLUMNS}")
    problems = []
    if df["ts"].isna().any():
        problems.append("missing timestamps")
    if (df["amount"] < 0).any():
        problems.append("negative amounts")
    unknown = set(df["type"].unique()) - set(TYPE_P)
    if unknown:
        problems.append(f"unknown transaction types {sorted(unknown)}")
    if not set(df["is_fraud"].unique()) <= {0, 1}:
        problems.append("is_fraud must be 0 or 1")
    if problems:
        raise ValueError(f"{source}: " + "; ".join(problems))
    if not df["ts"].is_monotonic_increasing:
        df = df.sort_values("ts", kind="stable").reset_index(drop=True)
    return df


# Type mix and amount scale roughly follow the published PaySim statistics.
TYPE_P = {"CASH_OUT": 0.352, "PAYMENT": 0.338, "CASH_IN": 0.22, "TRANSFER": 0.0838, "DEBIT": 0.0062}
AMOUNT_MU = {"CASH_OUT": 11.6, "PAYMENT": 8.9, "CASH_IN": 11.4, "TRANSFER": 12.8, "DEBIT": 8.2}


def _hourly_profile(n_steps: int) -> np.ndarray:
    hours = np.arange(n_steps) % 24
    w = 0.25 + np.exp(-((hours - 13.0) ** 2) / 18.0)
    return w / w.sum()


def generate(n: int = 1_000_000, n_steps: int = 744, fraud_rate: float = 0.0015, seed: int = 42) -> pd.DataFrame:
    rng = np.random.default_rng(seed)
    n_customers = max(1000, n // 3)
    n_merchants = max(200, n // 20)
    n_fraud_target = int(n * fraud_rate)
    n_legit = n - n_fraud_target

    # ---- legitimate traffic
    types = rng.choice(list(TYPE_P), size=n_legit, p=np.array(list(TYPE_P.values())) / sum(TYPE_P.values()))
    steps = rng.choice(np.arange(1, n_steps + 1), size=n_legit, p=_hourly_profile(n_steps))
    ts = BASE_TS + (steps - 1) * 3600 + rng.uniform(0, 3600, n_legit)
    mu = np.vectorize(AMOUNT_MU.get)(types)
    amount: np.ndarray = np.asarray(np.round(np.exp(rng.normal(mu, 1.0)), 2))

    # Activity is skewed: a minority of customers make most transactions.
    activity = rng.pareto(1.5, n_customers) + 1
    activity /= activity.sum()
    orig = rng.choice(n_customers, size=n_legit, p=activity)
    old_bo = np.round(np.exp(rng.normal(11.0, 1.8, n_legit)) * (rng.random(n_legit) > 0.3), 2)
    is_credit = types == "CASH_IN"
    new_bo = np.where(is_credit, old_bo + amount, np.maximum(old_bo - amount, 0.0))
    # PaySim balances are frequently inconsistent; keep some of that noise.
    noisy = rng.random(n_legit) < 0.25
    new_bo = np.where(noisy, 0.0, new_bo)

    is_payment = (types == "PAYMENT") | (types == "DEBIT")
    dest_cust = rng.integers(0, n_customers, n_legit)
    dest_merch = rng.integers(0, n_merchants, n_legit)
    name_dest = np.where(is_payment, np.char.add("M", dest_merch.astype(str)), np.char.add("C", dest_cust.astype(str)))
    has_balance = rng.random(n_legit) > 0.35
    old_bd = np.where(is_payment, 0.0, np.round(np.exp(rng.normal(12.0, 2.0, n_legit)) * has_balance, 2))
    new_bd = np.where(is_payment, 0.0, np.where(is_credit, np.maximum(old_bd - amount, 0.0), old_bd + amount))

    # Some legitimate transfers look like fraud: full-balance moves and bursts.
    drain = (types == "TRANSFER") & (rng.random(n_legit) < 0.08)
    amount = np.where(drain & (old_bo > 0), old_bo, amount)
    new_bo = np.where(drain & (old_bo > 0), 0.0, new_bo)

    legit = pd.DataFrame(
        {
            "ts": ts,
            "step": steps,
            "type": types,
            "amount": amount,
            "name_orig": np.char.add("C", orig.astype(str)),
            "old_balance_orig": old_bo,
            "new_balance_orig": new_bo,
            "name_dest": name_dest,
            "old_balance_dest": old_bd,
            "new_balance_dest": new_bd,
            "is_fraud": 0,
        }
    )

    # ---- fraud: account takeover, drain via transfers to a mule, mule cashes out
    rows: list[tuple] = []
    n_mules = max(20, n_fraud_target // 25)
    mules = rng.integers(n_customers, n_customers * 2, n_mules)
    step_p = _hourly_profile(n_steps)
    while len(rows) < n_fraud_target:
        victim = rng.integers(0, n_customers)
        mule = mules[rng.integers(0, n_mules)]
        t0 = BASE_TS + (rng.choice(n_steps, p=step_p)) * 3600 + rng.uniform(0, 3600)
        balance = float(np.round(np.exp(rng.normal(12.5, 1.5)), 2))
        n_transfers = rng.choice([1, 2, 3, 4], p=[0.5, 0.25, 0.15, 0.10])
        full_drain = rng.random() < 0.7
        to_move = balance if full_drain else balance * rng.uniform(0.3, 0.9)
        chunks = rng.dirichlet(np.ones(n_transfers)) * to_move
        t = t0
        remaining = balance
        mule_balance = float(np.round(np.exp(rng.normal(9.0, 2.0)), 2)) * (rng.random() < 0.5)
        for chunk in chunks:
            chunk = float(np.round(chunk, 2))
            # Some takeovers stay quiet: small payments instead of a big transfer.
            tx_type = "TRANSFER" if rng.random() < 0.95 else "PAYMENT"
            dest = f"C{mule}" if tx_type == "TRANSFER" else f"M{rng.integers(0, n_merchants)}"
            new_remaining = max(remaining - chunk, 0.0)
            rows.append(
                (
                    t,
                    tx_type,
                    chunk,
                    f"C{victim}",
                    remaining,
                    new_remaining,
                    dest,
                    mule_balance if tx_type == "TRANSFER" else 0.0,
                    mule_balance + chunk if tx_type == "TRANSFER" else 0.0,
                )
            )
            if tx_type == "TRANSFER":
                mule_balance += chunk
            remaining = new_remaining
            t += rng.exponential(240)
        if rng.random() < 0.8 and mule_balance > 0:
            t += rng.exponential(900)
            cash_out = float(np.round(mule_balance, 2))
            agent_balance = float(np.round(np.exp(rng.normal(12.0, 2.0)), 2))
            rows.append(
                (
                    t,
                    "CASH_OUT",
                    cash_out,
                    f"C{mule}",
                    mule_balance,
                    0.0,
                    f"C{rng.integers(0, n_customers)}",
                    agent_balance,
                    agent_balance + cash_out,
                )
            )

    fraud = pd.DataFrame(
        rows[:n_fraud_target],
        columns=[
            "ts",
            "type",
            "amount",
            "name_orig",
            "old_balance_orig",
            "new_balance_orig",
            "name_dest",
            "old_balance_dest",
            "new_balance_dest",
        ],
    )
    fraud = fraud[fraud["ts"] < BASE_TS + n_steps * 3600]
    fraud["step"] = ((fraud["ts"] - BASE_TS) // 3600 + 1).astype(int)
    fraud["is_fraud"] = 1
    return _finalise(pd.concat([legit, fraud], ignore_index=True))


def main() -> None:
    p = argparse.ArgumentParser(description="Generate PaySim-like synthetic transactions.")
    p.add_argument("--rows", type=int, default=1_000_000)
    p.add_argument("--steps", type=int, default=744)
    p.add_argument("--fraud-rate", type=float, default=0.0015)
    p.add_argument("--seed", type=int, default=42)
    p.add_argument("--out", default="data/transactions.parquet")
    a = p.parse_args()
    df = generate(a.rows, a.steps, a.fraud_rate, a.seed)
    out = Path(a.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    df.to_parquet(out, index=False) if out.suffix == ".parquet" else df.to_csv(out, index=False)
    print(f"wrote {len(df):,} rows, fraud={df['is_fraud'].sum():,} ({df['is_fraud'].mean():.4%}) -> {out}")


if __name__ == "__main__":
    main()
