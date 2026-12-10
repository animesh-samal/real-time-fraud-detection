"""Promote the challenger to champion in the MLflow registry.

Scoring pods poll the registry and hot-swap within MODEL_REFRESH_SECONDS. The previous
champion is kept under the ``previous-champion`` alias for rollback.
"""

from __future__ import annotations

import argparse
import os

import mlflow


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--model-name", default=os.getenv("MODEL_NAME", "fraud-lgbm"))
    p.add_argument(
        "--min-precision",
        type=float,
        default=0.0,
        help="Refuse promotion if the challenger's test precision@recall is below this.",
    )
    a = p.parse_args()

    client = mlflow.MlflowClient()
    challenger = client.get_model_version_by_alias(a.model_name, "challenger")
    precision = float(challenger.tags.get("precision_at_recall", 0))
    if precision < a.min_precision:
        raise SystemExit(f"challenger v{challenger.version} precision {precision:.3f} < {a.min_precision}")
    try:
        champion = client.get_model_version_by_alias(a.model_name, "champion")
        client.set_registered_model_alias(a.model_name, "previous-champion", champion.version)
    except mlflow.exceptions.MlflowException:
        champion = None
    client.set_registered_model_alias(a.model_name, "champion", challenger.version)
    print(f"champion: v{champion.version if champion else '-'} -> v{challenger.version}")


if __name__ == "__main__":
    main()
