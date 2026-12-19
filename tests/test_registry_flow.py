"""End to end through a real MLflow registry (local SQLite): train and register two models
with the training CLI, serve them by alias, promote, and watch the service pick it up."""

import sys

import pytest

from fraud.features import FEATURE_NAMES
from fraud.serving.models import ModelStore
from fraud.training import train as train_cli
from fraud.training.promote import promote


@pytest.fixture
def registry(tmp_path, monkeypatch):
    uri = f"sqlite:///{tmp_path / 'mlflow.db'}"
    monkeypatch.setenv("MLFLOW_TRACKING_URI", uri)
    monkeypatch.setenv("MLFLOW_DISABLE_TELEMETRY", "true")
    monkeypatch.chdir(tmp_path)  # the local artifact store is created under the working directory
    import mlflow

    mlflow.set_tracking_uri(uri)
    return mlflow.MlflowClient(tracking_uri=uri, registry_uri=uri)


def run_train(monkeypatch, *args):
    monkeypatch.setattr(sys, "argv", ["train", "--rows", "100000", "--register", *args])
    train_cli.main()


def test_train_register_serve_promote(registry, monkeypatch, tmp_path):
    run_train(monkeypatch, "--profile", "baseline", "--alias", "champion", "--out", str(tmp_path / "a"))
    run_train(monkeypatch, "--profile", "deep", "--alias", "challenger", "--out", str(tmp_path / "b"))

    champion = registry.get_model_version_by_alias("fraud-lgbm", "champion")
    assert 0 < float(champion.tags["threshold"]) < 1
    card = (tmp_path / "a" / "baseline_model_card.md").read_text()
    assert "Precision at 80% recall" in card and "Split by time" in card
    import mlflow

    logged = mlflow.artifacts.load_text(f"runs:/{champion.run_id}/model_card.md")
    assert logged == card
    assert float(champion.tags["precision_at_recall"]) > 0

    store = ModelStore("fraud-lgbm", {"champion": "champion", "challenger": "challenger"}, None, 0)
    store.refresh()
    assert store.get("champion").version == "1" and store.get("challenger").version == "2"
    assert store.get("champion").feature_names == tuple(FEATURE_NAMES)
    assert store.get("champion").threshold == pytest.approx(float(champion.tags["threshold"]))

    promote(registry, "fraud-lgbm")
    store.refresh()  # what the background thread does every MODEL_REFRESH_SECONDS
    assert store.get("champion").version == "2"


def test_training_gate_fails_the_process(registry, monkeypatch, tmp_path):
    with pytest.raises(SystemExit):
        run_train(monkeypatch, "--alias", "challenger", "--min-precision", "1.01", "--out", str(tmp_path / "c"))


def test_if_missing_skips_training(registry, monkeypatch, tmp_path, capsys):
    run_train(monkeypatch, "--alias", "champion", "--out", str(tmp_path / "d"))
    run_train(monkeypatch, "--alias", "champion", "--if-missing", "--out", str(tmp_path / "e"))
    assert "skipping training" in capsys.readouterr().out
    assert not (tmp_path / "e").exists()
