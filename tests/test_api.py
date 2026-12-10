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


def test_no_model_returns_503(monkeypatch, tmp_path):
    monkeypatch.delenv("MLFLOW_TRACKING_URI", raising=False)
    store = ModelStore("fraud-lgbm", {"champion": "champion"}, str(tmp_path), 0)
    features = FeatureStore(fakeredis.FakeAsyncRedis(decode_responses=True))
    with TestClient(create_app(features, store)) as c:
        assert c.post("/score", json=TX).status_code == 503
        assert c.get("/readyz").status_code == 503
