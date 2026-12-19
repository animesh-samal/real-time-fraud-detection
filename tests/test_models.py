import json

import lightgbm as lgb
import numpy as np

from fraud.features import FEATURE_NAMES
from fraud.serving.models import ModelStore


def _save(path, names, version, threshold=0.4):
    rng = np.random.default_rng(0)
    x = rng.random((200, len(names)))
    y = (x[:, 0] > 0.5).astype(int)
    booster = lgb.train({"objective": "binary", "verbose": -1}, lgb.Dataset(x, y, feature_name=list(names)), 5)
    booster.save_model(path.with_suffix(".txt"))
    path.with_suffix(".json").write_text(json.dumps({"version": version, "threshold": threshold}))


def test_local_models_load_with_threshold(tmp_path, monkeypatch):
    monkeypatch.delenv("MLFLOW_TRACKING_URI", raising=False)
    _save(tmp_path / "champion", FEATURE_NAMES, "v7", 0.42)
    store = ModelStore("fraud-lgbm", {"champion": "champion", "challenger": "challenger"}, str(tmp_path), 0)
    store.refresh()
    assert store.info() == {"champion": {"version": "v7", "threshold": 0.42}}
    assert store.get("challenger") is None
    x = np.zeros((1, len(FEATURE_NAMES)))
    assert 0.0 <= store.get("champion").predict(x) <= 1.0


def test_model_with_wrong_features_is_rejected(tmp_path, monkeypatch):
    # A model trained on a different feature set must never serve: the vector order would be wrong.
    monkeypatch.delenv("MLFLOW_TRACKING_URI", raising=False)
    _save(tmp_path / "champion", [f"other_{i}" for i in range(len(FEATURE_NAMES))], "bad")
    store = ModelStore("fraud-lgbm", {"champion": "champion"}, str(tmp_path), 0)
    store.refresh()
    assert store.get("champion") is None
