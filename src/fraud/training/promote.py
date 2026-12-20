"""Promote the challenger to champion in the MLflow registry, or roll back.

Scoring pods poll the registry and hot-swap within MODEL_REFRESH_SECONDS. The previous
champion is kept under the ``previous-champion`` alias, and ``--rollback`` restores it.
"""

from __future__ import annotations

import argparse
import os

import mlflow
from mlflow.exceptions import MlflowException

CHAMPION, CHALLENGER, PREVIOUS = "champion", "challenger", "previous-champion"


def _version(client: mlflow.MlflowClient, model_name: str, alias: str) -> str | None:
    try:
        return str(client.get_model_version_by_alias(model_name, alias).version)
    except MlflowException:
        return None


def promote(client: mlflow.MlflowClient, model_name: str, min_precision: float = 0.0) -> str:
    """Point ``champion`` at the challenger. Running it twice changes nothing."""
    challenger = client.get_model_version_by_alias(model_name, CHALLENGER)
    precision = float(challenger.tags.get("precision_at_recall", 0))
    if precision < min_precision:
        raise SystemExit(f"challenger v{challenger.version} precision {precision:.3f} < {min_precision}")
    champion = _version(client, model_name, CHAMPION)
    if champion == str(challenger.version):
        return f"champion is already v{champion}; nothing to do"
    if champion is not None:
        client.set_registered_model_alias(model_name, PREVIOUS, champion)
    client.set_registered_model_alias(model_name, CHAMPION, challenger.version)
    return f"champion: v{champion or '-'} -> v{challenger.version}"


def rollback(client: mlflow.MlflowClient, model_name: str) -> str:
    """Point ``champion`` back at ``previous-champion`` and keep the current one as previous."""
    previous = _version(client, model_name, PREVIOUS)
    if previous is None:
        raise SystemExit(f"no {PREVIOUS} alias on {model_name}; nothing to roll back to")
    champion = _version(client, model_name, CHAMPION)
    if champion == previous:
        return f"champion is already v{champion}; nothing to do"
    client.set_registered_model_alias(model_name, CHAMPION, previous)
    if champion is not None:
        client.set_registered_model_alias(model_name, PREVIOUS, champion)
    return f"champion: v{champion or '-'} -> v{previous} (rollback)"


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--model-name", default=os.getenv("MODEL_NAME", "fraud-lgbm"))
    p.add_argument(
        "--min-precision",
        type=float,
        default=0.0,
        help="Refuse promotion if the challenger's test precision@recall is below this.",
    )
    p.add_argument("--rollback", action="store_true", help="Restore the previous champion instead of promoting.")
    a = p.parse_args()

    client = mlflow.MlflowClient()
    print(rollback(client, a.model_name) if a.rollback else promote(client, a.model_name, a.min_precision))


if __name__ == "__main__":
    main()
