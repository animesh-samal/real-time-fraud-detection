"""Train a LightGBM fraud model on point-in-time features and register it in MLflow.

Splits are by time, never random: the model is validated and tested on transactions
that happen after everything it was trained on, and features only use history that
existed when each transaction occurred.
"""

from __future__ import annotations

import argparse
import json
import os
from dataclasses import asdict, dataclass
from pathlib import Path

import lightgbm as lgb
import numpy as np
import pandas as pd
from sklearn.metrics import average_precision_score, precision_recall_curve, roc_auc_score

from fraud import paysim
from fraud.features import FEATURE_NAMES, offline_features

PROFILES = {
    # Champion baseline.
    "baseline": dict(
        num_leaves=31,
        learning_rate=0.05,
        min_child_samples=100,
        feature_fraction=0.8,
        bagging_fraction=0.8,
        bagging_freq=1,
        lambda_l2=1.0,
    ),
    # Wider trees, stronger regularisation; used as the shadow challenger.
    "deep": dict(
        num_leaves=63,
        learning_rate=0.05,
        min_child_samples=50,
        feature_fraction=0.7,
        bagging_fraction=0.8,
        bagging_freq=1,
        lambda_l2=5.0,
    ),
}


@dataclass
class EvalResult:
    precision_at_recall: float
    threshold_at_recall: float
    pr_auc: float
    roc_auc: float
    precision_at_val_threshold: float
    recall_at_val_threshold: float
    positives: int
    negatives: int


def precision_at_recall(y: np.ndarray, p: np.ndarray, target: float) -> tuple[float, float]:
    """Highest precision achievable with recall >= target, and the threshold that gives it."""
    precision, recall, thresholds = precision_recall_curve(y, p)
    ok = recall[:-1] >= target
    if not ok.any():
        return 0.0, 1.0
    idx = np.argmax(np.where(ok, precision[:-1], -1))
    return float(precision[idx]), float(thresholds[idx])


def evaluate(y: np.ndarray, p: np.ndarray, target: float, val_threshold: float) -> EvalResult:
    prec, thr = precision_at_recall(y, p, target)
    pred = p >= val_threshold
    tp = int((pred & (y == 1)).sum())
    return EvalResult(
        precision_at_recall=prec,
        threshold_at_recall=thr,
        pr_auc=float(average_precision_score(y, p)),
        roc_auc=float(roc_auc_score(y, p)),
        precision_at_val_threshold=tp / max(int(pred.sum()), 1),
        recall_at_val_threshold=tp / max(int(y.sum()), 1),
        positives=int(y.sum()),
        negatives=int((y == 0).sum()),
    )


def time_split(df: pd.DataFrame, val_frac: float, test_frac: float) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    t = df["ts"].to_numpy()
    t_val, t_test = np.quantile(t, [1 - val_frac - test_frac, 1 - test_frac])
    return t < t_val, (t >= t_val) & (t < t_test), t >= t_test


def train(
    df: pd.DataFrame,
    profile: str,
    target_recall: float,
    val_frac: float = 0.1,
    test_frac: float = 0.2,
    num_rounds: int = 600,
    seed: int = 42,
):
    df = df.sort_values("ts", kind="stable").reset_index(drop=True)
    X = offline_features(df)
    y = df["is_fraud"].to_numpy()
    tr, va, te = time_split(df, val_frac, test_frac)

    pos, neg = int(y[tr].sum()), int((y[tr] == 0).sum())
    params = dict(
        objective="binary",
        metric="average_precision",
        verbosity=-1,
        seed=seed,
        **PROFILES[profile],
    )
    dtrain = lgb.Dataset(X[tr], y[tr], feature_name=FEATURE_NAMES, categorical_feature=["type_code"])
    dval = lgb.Dataset(X[va], y[va], reference=dtrain)
    booster = lgb.train(
        params,
        dtrain,
        num_boost_round=num_rounds,
        valid_sets=[dval],
        callbacks=[lgb.early_stopping(100, verbose=False), lgb.log_evaluation(0)],
    )

    p_val = np.asarray(booster.predict(X[va], num_iteration=booster.best_iteration))
    _, val_threshold = precision_at_recall(y[va], p_val, target_recall)
    p_test = np.asarray(booster.predict(X[te], num_iteration=booster.best_iteration))
    result = evaluate(y[te], p_test, target_recall, val_threshold)
    info = dict(
        rows=len(df),
        train_rows=int(tr.sum()),
        val_rows=int(va.sum()),
        test_rows=int(te.sum()),
        imbalance_ratio=round(neg / max(pos, 1), 1),
        best_iteration=booster.best_iteration,
        decision_threshold=val_threshold,
        params=params,
    )
    return booster, result, info


def model_card(summary: dict, data: str) -> str:
    """A short model card: what the model is for, how it was evaluated, and its limits."""
    pct = f"{summary['target_recall']:.0%}"
    return f"""# Model card: fraud-lgbm ({summary["profile"]})

## Intended use
Scores card and payment transactions for fraud risk in real time. The score ranks risk;
the decision threshold turns it into a flag for review or decline. Not for credit decisions.

## Data
- Source: {data}
- Rows: {summary["rows"]:,} (train {summary["train_rows"]:,}, validation {summary["val_rows"]:,}, \
test {summary["test_rows"]:,})
- Split by time: validation and test come strictly after training.
- Class imbalance: 1:{summary["imbalance_ratio"]:.0f} (fraud to legitimate)
- Features: {len(FEATURE_NAMES)} point-in-time features (event, 1h and 24h rolling, derived); see src/fraud/features.py

## Evaluation on the held-out test period
| Metric | Value |
|---|---|
| Precision at {pct} recall | {summary["precision_at_recall"]:.3f} |
| PR-AUC | {summary["pr_auc"]:.3f} |
| ROC-AUC | {summary["roc_auc"]:.3f} |
| Decision threshold (chosen on validation at {pct} recall) | {summary["decision_threshold"]:.4f} |
| Precision / recall at that threshold | {summary["precision_at_val_threshold"]:.3f} / \
{summary["recall_at_val_threshold"]:.3f} |
| Fraud cases in test | {summary["positives"]} |

## Limitations
- Trained on {data}; metrics on real traffic will differ, and fraud patterns drift.
- Few positive cases in test make precision noisy; compare models on PR-AUC as well.
- Labels arrive late in production. Release new versions in shadow first and watch disagreement.
- Account identifiers only feed velocity features; no demographic attributes are used.
"""


def log_to_mlflow(booster: lgb.Booster, result: EvalResult, info: dict, args, card: str = "") -> str | None:
    import mlflow
    import mlflow.lightgbm
    from mlflow.models import infer_signature

    mlflow.set_experiment(args.experiment)
    with mlflow.start_run(run_name=f"lgbm-{args.profile}") as run:
        mlflow.log_params(info["params"])
        mlflow.log_params(
            {
                "profile": args.profile,
                "target_recall": args.target_recall,
                "data": args.data or "synthetic",
                "rows": info["rows"],
                "best_iteration": info["best_iteration"],
            }
        )
        mlflow.log_metrics({f"test_{k}": float(v) for k, v in asdict(result).items()})
        mlflow.log_metrics(
            {"imbalance_ratio": info["imbalance_ratio"], "decision_threshold": info["decision_threshold"]}
        )
        importance = dict(zip(FEATURE_NAMES, booster.feature_importance("gain").round(2).tolist(), strict=True))
        mlflow.log_dict(importance, "feature_importance.json")
        mlflow.log_dict({"feature_names": FEATURE_NAMES, "threshold": info["decision_threshold"]}, "serving.json")
        if card:
            mlflow.log_text(card, "model_card.md")
        example = pd.DataFrame(np.zeros((1, len(FEATURE_NAMES))), columns=FEATURE_NAMES)
        model_info = mlflow.lightgbm.log_model(
            booster,
            name="model",
            input_example=example,
            signature=infer_signature(example, np.array([0.0])),
            registered_model_name=args.model_name if args.register else None,
        )
        if not args.register:
            return None
        version = str(model_info.registered_model_version)
        client = mlflow.MlflowClient()
        client.set_model_version_tag(args.model_name, version, "threshold", str(info["decision_threshold"]))
        client.set_model_version_tag(
            args.model_name, version, "precision_at_recall", f"{result.precision_at_recall:.4f}"
        )
        client.set_model_version_tag(args.model_name, version, "run_id", run.info.run_id)
        for alias in args.alias:
            client.set_registered_model_alias(args.model_name, alias, version)
        return version


def aliases_exist(model_name: str, aliases: list[str]) -> bool:
    import mlflow

    client = mlflow.MlflowClient()
    try:
        for alias in aliases:
            client.get_model_version_by_alias(model_name, alias)
    except mlflow.exceptions.MlflowException:
        return False
    return True


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--data", help="PaySim CSV or generated parquet. Omit to generate synthetic data.")
    p.add_argument("--rows", type=int, default=1_000_000, help="Rows to generate when --data is omitted.")
    p.add_argument("--profile", choices=sorted(PROFILES), default="baseline")
    p.add_argument("--target-recall", type=float, default=0.8)
    p.add_argument("--experiment", default=os.getenv("MLFLOW_EXPERIMENT", "fraud-detection"))
    p.add_argument("--model-name", default=os.getenv("MODEL_NAME", "fraud-lgbm"))
    p.add_argument("--register", action="store_true", help="Register in the MLflow model registry.")
    p.add_argument("--alias", action="append", default=[], help="Registry alias to set, e.g. champion. Repeatable.")
    p.add_argument("--no-mlflow", action="store_true", help="Skip MLflow logging.")
    p.add_argument("--out", default="artifacts", help="Local directory for model file and metrics.")
    p.add_argument("--if-missing", action="store_true", help="Exit without training if every --alias already exists.")
    p.add_argument("--min-precision", type=float, default=0.0, help="Fail if test precision@recall is below this.")
    args = p.parse_args()

    if args.if_missing and args.alias and aliases_exist(args.model_name, args.alias):
        print(f"{args.model_name} already has aliases {args.alias}; skipping training")
        return

    df = paysim.load(args.data) if args.data else paysim.generate(args.rows)
    booster, result, info = train(df, args.profile, args.target_recall)

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    booster.save_model(out / f"{args.profile}.txt", num_iteration=booster.best_iteration)
    summary = {
        "profile": args.profile,
        "target_recall": args.target_recall,
        **asdict(result),
        **{k: v for k, v in info.items() if k != "params"},
    }
    (out / f"{args.profile}_metrics.json").write_text(json.dumps(summary, indent=2))
    card = model_card(summary, args.data or f"synthetic PaySim-like data ({len(df):,} rows)")
    (out / f"{args.profile}_model_card.md").write_text(card)
    print(json.dumps(summary, indent=2))

    if not args.no_mlflow:
        version = log_to_mlflow(booster, result, info, args, card)
        if version:
            print(f"registered {args.model_name} v{version} aliases={args.alias}")

    if result.precision_at_recall < args.min_precision:
        raise SystemExit(
            f"precision@{args.target_recall:.0%} recall {result.precision_at_recall:.3f} "
            f"< required {args.min_precision}"
        )


if __name__ == "__main__":
    main()
