import numpy as np
import pandas as pd

from fraud import paysim
from fraud.training.train import time_split


def test_generate_schema_order_and_determinism():
    a = paysim.generate(n=5_000, n_steps=48, seed=11)
    b = paysim.generate(n=5_000, n_steps=48, seed=11)
    assert list(a.columns) == paysim.COLUMNS
    assert a["ts"].is_monotonic_increasing and a["tx_id"].is_unique
    pd.testing.assert_frame_equal(a, b)
    assert set(a["type"]) <= {"PAYMENT", "TRANSFER", "CASH_OUT", "DEBIT", "CASH_IN"}
    assert (a["amount"] >= 0).all()
    assert a["ts"].min() >= paysim.BASE_TS and a["ts"].max() < paysim.BASE_TS + 48 * 3600


def test_generate_is_heavily_imbalanced():
    df = paysim.generate(n=50_000, n_steps=72, fraud_rate=0.002, seed=5)
    rate = df["is_fraud"].mean()
    assert 0 < rate < 0.01


def test_load_maps_public_paysim_columns(tmp_path):
    raw = pd.DataFrame(
        {
            "step": [2, 1],
            "type": ["TRANSFER", "PAYMENT"],
            "amount": [181.0, 9839.64],
            "nameOrig": ["C1305486145", "C1231006815"],
            "oldbalanceOrg": [181.0, 170136.0],
            "newbalanceOrig": [0.0, 160296.36],
            "nameDest": ["C553264065", "M1979787155"],
            "oldbalanceDest": [0.0, 0.0],
            "newbalanceDest": [0.0, 0.0],
            "isFraud": [1, 0],
            "isFlaggedFraud": [0, 0],
        }
    )
    path = tmp_path / "paysim.csv"
    raw.to_csv(path, index=False)
    df = paysim.load(path)
    assert list(df.columns) == paysim.COLUMNS
    # Sorted by time; each row's timestamp falls inside its hourly step.
    assert df["name_orig"].tolist() == ["C1231006815", "C1305486145"]
    start = paysim.BASE_TS + (df["step"].to_numpy() - 1) * 3600
    assert ((df["ts"] >= start) & (df["ts"] < start + 3600)).all()
    assert df["is_fraud"].dtype == np.int8


def test_time_split_never_trains_on_the_future(small_df):
    train, val, test = time_split(small_df, 0.2, 0.2)
    assert not (train & val).any() and not (val & test).any() and (train | val | test).all()
    ts = small_df["ts"]
    assert ts[train].max() <= ts[val].min() and ts[val].max() <= ts[test].min()


def test_load_rejects_unusable_files(tmp_path):
    import pytest

    good = paysim.generate(n=2_000, n_steps=24, seed=2)
    path = tmp_path / "ok.parquet"
    good.sample(frac=1.0, random_state=0).to_parquet(path)  # shuffled on purpose
    assert paysim.load(path)["ts"].is_monotonic_increasing

    bad = tmp_path / "bad.csv"
    good.drop(columns=["name_dest"]).to_csv(bad, index=False)
    with pytest.raises(ValueError, match="missing columns"):
        paysim.load(bad)

    weird = tmp_path / "weird.csv"
    good.assign(type="WIRE", amount=-1.0).to_csv(weird, index=False)
    with pytest.raises(ValueError, match="negative amounts.*unknown transaction types"):
        paysim.load(weird)
