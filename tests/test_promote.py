import mlflow
import pytest
from mlflow.exceptions import MlflowException

from fraud.training.promote import promote, rollback

NAME = "fraud-lgbm"


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("MLFLOW_DISABLE_TELEMETRY", "true")
    uri = f"sqlite:///{tmp_path / 'mlflow.db'}"
    c = mlflow.MlflowClient(tracking_uri=uri, registry_uri=uri)
    c.create_registered_model(NAME)
    for precision in ("0.70", "0.80"):
        c.create_model_version(NAME, source=str(tmp_path), tags={"precision_at_recall": precision})
    return c


def alias(c, name):
    try:
        return str(c.get_model_version_by_alias(NAME, name).version)
    except MlflowException:
        return None


def test_first_promotion_has_no_previous(client):
    client.set_registered_model_alias(NAME, "challenger", "1")
    promote(client, NAME)
    assert alias(client, "champion") == "1" and alias(client, "previous-champion") is None


def test_promote_is_idempotent_and_rollback_restores(client):
    client.set_registered_model_alias(NAME, "champion", "1")
    client.set_registered_model_alias(NAME, "challenger", "2")
    promote(client, NAME)
    assert (alias(client, "champion"), alias(client, "previous-champion")) == ("2", "1")

    # A second run must not overwrite the rollback target with the new champion.
    assert "nothing to do" in promote(client, NAME)
    assert alias(client, "previous-champion") == "1"

    rollback(client, NAME)
    assert (alias(client, "champion"), alias(client, "previous-champion")) == ("1", "2")


def test_precision_gate(client):
    client.set_registered_model_alias(NAME, "challenger", "1")
    with pytest.raises(SystemExit):
        promote(client, NAME, min_precision=0.75)
    assert alias(client, "champion") is None


def test_rollback_without_previous_fails(client):
    client.set_registered_model_alias(NAME, "champion", "1")
    with pytest.raises(SystemExit):
        rollback(client, NAME)
