import json

import fakeredis
import pytest
from fastapi.testclient import TestClient

from fraud.serving.app import create_app
from fraud.serving.feature_store import FeatureStore
from fraud.serving.models import ModelStore
from fraud.training.train import train


@pytest.fixture(scope="module")
def model_dir(tmp_path_factory, small_df):
    d = tmp_path_factory.mktemp("models")
    for role, profile in (("champion", "baseline"), ("challenger", "deep")):
        booster, _, info = train(small_df, profile, 0.8, num_rounds=50)
        booster.save_model(d / f"{role}.txt")
        (d / f"{role}.json").write_text(json.dumps({"version": profile, "threshold": info["decision_threshold"]}))
    return d


@pytest.fixture
def client(model_dir, monkeypatch):
    monkeypatch.delenv("MLFLOW_TRACKING_URI", raising=False)
    store = ModelStore("fraud-lgbm", {"champion": "champion", "challenger": "challenger"}, str(model_dir), 0)
    features = FeatureStore(fakeredis.FakeAsyncRedis(decode_responses=True))
    with TestClient(create_app(features, store)) as c:
        yield c


TX = {
    "tx_id": "t1",
    "ts": 1_735_700_000.0,
    "type": "TRANSFER",
    "amount": 181.0,
    "name_orig": "C1",
    "old_balance_orig": 181.0,
    "new_balance_orig": 0.0,
    "name_dest": "C2",
    "old_balance_dest": 0.0,
    "new_balance_dest": 0.0,
}


def test_score_and_shadow(client):
    r = client.post("/score", json=TX)
    assert r.status_code == 200, r.text
    body = r.json()
    assert 0.0 <= body["score"] <= 1.0 and body["model_version"] == "baseline"
    assert client.get("/readyz").status_code == 200
    metrics = client.get("/metrics").text
    assert "fraud_shadow_comparisons_total 1.0" in metrics
    assert "fraud_predictions_total{decision=" in metrics and 'role="challenger"' in metrics


def test_validation(client):
    assert client.post("/score", json={**TX, "amount": -1}).status_code == 422
    assert client.post("/score", json={**TX, "type": "WIRE"}).status_code == 422
    assert client.post("/score", json={**TX, "name_orig": ""}).status_code == 422
    assert client.post("/score", json={**TX, "ts": 0}).status_code == 422
    assert client.post("/score", json={k: v for k, v in TX.items() if k != "name_dest"}).status_code == 422


def test_no_model_returns_503(monkeypatch, tmp_path):
    monkeypatch.delenv("MLFLOW_TRACKING_URI", raising=False)
    store = ModelStore("fraud-lgbm", {"champion": "champion"}, str(tmp_path), 0)
    features = FeatureStore(fakeredis.FakeAsyncRedis(decode_responses=True))
    with TestClient(create_app(features, store)) as c:
        assert c.post("/score", json=TX).status_code == 503
        assert c.get("/readyz").status_code == 503


class BrokenFeatureStore(FeatureStore):
    async def fetch(self, tx):
        raise ConnectionError("redis://secret-host:6379 refused")


def test_feature_store_error_is_503_without_internals(model_dir, monkeypatch):
    monkeypatch.delenv("MLFLOW_TRACKING_URI", raising=False)
    store = ModelStore("fraud-lgbm", {"champion": "champion"}, str(model_dir), 0)
    features = BrokenFeatureStore(fakeredis.FakeAsyncRedis(decode_responses=True))
    with TestClient(create_app(features, store)) as c:
        r = c.post("/score", json=TX)
        assert r.status_code == 503 and "secret-host" not in r.text


def test_shadow_skipped_when_challenger_is_champion(model_dir, tmp_path, monkeypatch):
    # After a promotion both aliases resolve to one version: no self-comparison.
    monkeypatch.delenv("MLFLOW_TRACKING_URI", raising=False)
    for role in ("champion", "challenger"):
        (tmp_path / f"{role}.txt").write_text((model_dir / "champion.txt").read_text())
        (tmp_path / f"{role}.json").write_text((model_dir / "champion.json").read_text())
    store = ModelStore("fraud-lgbm", {"champion": "champion", "challenger": "challenger"}, str(tmp_path), 0)
    features = FeatureStore(fakeredis.FakeAsyncRedis(decode_responses=True))
    with TestClient(create_app(features, store)) as c:
        before = c.get("/metrics").text
        assert c.post("/score", json=TX).status_code == 200
        after = c.get("/metrics").text

    def comparisons(text):
        line = next((x for x in text.splitlines() if x.startswith("fraud_shadow_comparisons_total ")), "x 0")
        return float(line.split()[1])

    assert comparisons(after) == comparisons(before)


def test_api_types_match_feature_encoding():
    # The request contract and the model's type encoding must not drift apart.
    from typing import get_args

    from fraud.features import TX_TYPES
    from fraud.serving.app import TxType

    assert set(get_args(TxType)) == set(TX_TYPES)


def test_explain_returns_top_risk_drivers(client):
    plain = client.post("/score", json=TX).json()
    assert plain["reasons"] is None
    body = client.post("/score?explain=true", json=TX).json()
    assert body["score"] == plain["score"]
    reasons = body["reasons"]
    assert 0 < len(reasons) <= 3
    contributions = [r["contribution"] for r in reasons]
    assert all(c > 0 for c in contributions) and contributions == sorted(contributions, reverse=True)
    from fraud.features import FEATURE_NAMES

    assert {r["feature"] for r in reasons} <= set(FEATURE_NAMES)


def test_api_key_is_enforced_only_when_configured(client, monkeypatch):
    assert client.post("/score", json=TX).status_code == 200  # no key configured: open
    monkeypatch.setenv("SCORING_API_KEY", "s3cret")
    assert client.post("/score", json=TX).status_code == 401
    assert client.post("/score", json=TX, headers={"Authorization": "Bearer wrong"}).status_code == 401
    assert client.post("/score", json=TX, headers={"Authorization": "Basic s3cret"}).status_code == 401
    ok = client.post("/score", json=TX, headers={"Authorization": "Bearer s3cret"})
    assert ok.status_code == 200
    assert client.get("/healthz").status_code == 200  # probes never need the key


def test_event_age_is_recorded_for_live_events(client):
    import time

    def count():
        text = client.get("/metrics").text
        line = next((x for x in text.splitlines() if x.startswith("fraud_event_age_seconds_count")), "x 0")
        return float(line.split()[1])

    before = count()
    client.post("/score", json={**TX, "ts": time.time() - 0.2})
    client.post("/score", json=TX)  # historical replay timestamp: not an event age
    assert count() == before + 1


def test_batch_matches_single_scoring_in_order(client):
    txs = [
        TX,
        {**TX, "tx_id": "t2", "type": "PAYMENT", "amount": 12.5, "name_dest": "M7"},
        {**TX, "tx_id": "t3", "type": "CASH_OUT", "amount": 9_000.0, "old_balance_orig": 9_000.0},
    ]

    def comparisons():
        text = client.get("/metrics").text
        line = next((x for x in text.splitlines() if x.startswith("fraud_shadow_comparisons_total ")), "x 0")
        return float(line.split()[1])

    before = comparisons()
    r = client.post("/score/batch", json={"transactions": txs})
    assert r.status_code == 200, r.text
    results = r.json()["results"]
    assert [x["tx_id"] for x in results] == ["t1", "t2", "t3"]
    assert comparisons() == before + 3  # the challenger shadows every event in the batch
    for tx, got in zip(txs, results, strict=True):
        single = client.post("/score", json=tx).json()
        assert got["score"] == pytest.approx(single["score"], rel=1e-12)
        assert got["is_fraud"] == single["is_fraud"] and got["reasons"] is None


def test_batch_limits(client):
    assert client.post("/score/batch", json={"transactions": []}).status_code == 422
    too_many = {"transactions": [{**TX, "tx_id": f"t{i}"} for i in range(1001)]}
    assert client.post("/score/batch", json=too_many).status_code == 422
    one_bad = {"transactions": [TX, {**TX, "type": "WIRE"}]}
    assert client.post("/score/batch", json=one_bad).status_code == 422


def test_fetch_many_matches_fetch():
    import asyncio

    from fraud.streaming.redis_sink import write_buckets

    server = fakeredis.FakeServer()
    ts = TX["ts"]
    write_buckets(fakeredis.FakeRedis(server=server), [("orig", "C1", int(ts // 60) - 2, 3, 30.0)], "m")
    store = FeatureStore(fakeredis.FakeAsyncRedis(server=server, decode_responses=True))
    txs = [TX, {**TX, "name_orig": "C9"}]

    async def go():
        return await store.fetch_many(txs), [await store.fetch(t) for t in txs]

    many, singles = asyncio.run(go())
    assert many == singles
    assert any(v is not None for v in many[0][("orig", "1h")])


def test_feature_age_is_exported(model_dir, monkeypatch):
    import time

    from fraud.streaming.redis_sink import mark_batch

    monkeypatch.delenv("MLFLOW_TRACKING_URI", raising=False)
    monkeypatch.setenv("FEATURE_AGE_SECONDS", "0.01")
    server = fakeredis.FakeServer()
    mark_batch(fakeredis.FakeRedis(server=server), "m", now=time.time() - 42)
    store = ModelStore("fraud-lgbm", {"champion": "champion"}, str(model_dir), 0)
    features = FeatureStore(fakeredis.FakeAsyncRedis(server=server, decode_responses=True))
    with TestClient(create_app(features, store)) as c:
        time.sleep(0.1)
        line = next(x for x in c.get("/metrics").text.splitlines() if x.startswith("fraud_feature_age_seconds "))
        assert 41 < float(line.split()[1]) < 50


def test_full_batch_fits_the_body_limit(client):
    full = {"transactions": [{**TX, "tx_id": f"t{i}", "name_orig": f"C{i:0>40}"} for i in range(1000)]}
    assert len(json.dumps(full)) < 1024 * 1024
    assert client.post("/score/batch", json=full).status_code == 200


def test_oversized_bodies_are_rejected_before_parsing(client):
    big = b'{"transactions": [' + b" " * (1024 * 1024) + b"]}"
    r = client.post("/score/batch", content=big, headers={"content-type": "application/json"})
    assert r.status_code == 413 and r.json() == {"detail": "request body too large"}

    def chunked():  # no Content-Length: the limit must count the bytes received
        yield b'{"transactions": ['
        for _ in range(64):
            yield b" " * 32 * 1024
        yield b"]}"

    r = client.post("/score/batch", content=chunked(), headers={"content-type": "application/json"})
    assert r.status_code == 413
    assert client.post("/score", json=TX).status_code == 200
