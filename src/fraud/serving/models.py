"""Champion and challenger models held in memory, refreshed from the MLflow registry."""

from __future__ import annotations

import json
import logging
import os
import threading
from dataclasses import dataclass
from pathlib import Path

import lightgbm as lgb
import numpy as np

from fraud.features import FEATURE_NAMES
from fraud.serving.metrics import MODEL_INFO

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class LoadedModel:
    role: str
    version: str
    booster: lgb.Booster
    threshold: float
    feature_names: tuple[str, ...]

    def predict(self, x: np.ndarray) -> float:
        return float(self.booster.predict(x, num_threads=1)[0])

    def predict_many(self, x: np.ndarray) -> np.ndarray:
        """Scores for a matrix of feature rows, in one vectorised call."""
        return np.asarray(self.booster.predict(x, num_threads=1), dtype=np.float64)

    def explain(self, x: np.ndarray, top: int = 3) -> list[tuple[str, float]]:
        """Features that pushed this score up the most, with their contribution in log-odds.

        Uses LightGBM's built-in TreeSHAP (``pred_contrib``); the last column is the bias term.
        Only positive contributions are returned: they are the reasons a payment looks risky.
        """
        contrib = self.booster.predict(x, num_threads=1, pred_contrib=True)[0][:-1]
        order = np.argsort(contrib)[::-1][:top]
        return [(self.feature_names[i], float(contrib[i])) for i in order if contrib[i] > 0]


def _find_model_file(root: Path) -> Path:
    for name in ("model.lgb", "model.txt"):
        hits = list(root.rglob(name))
        if hits:
            return hits[0]
    raise FileNotFoundError(f"no LightGBM model file under {root}")


def load_from_registry(model_name: str, alias: str, role: str) -> LoadedModel:
    import mlflow

    client = mlflow.MlflowClient()
    mv = client.get_model_version_by_alias(model_name, alias)
    local = Path(mlflow.artifacts.download_artifacts(artifact_uri=f"models:/{model_name}/{mv.version}"))
    booster = lgb.Booster(model_file=str(_find_model_file(local)))
    threshold = float(mv.tags.get("threshold", 0.5))
    return LoadedModel(role, str(mv.version), booster, threshold, tuple(booster.feature_name()))


def load_from_dir(model_dir: Path, role: str) -> LoadedModel:
    """Local fallback: ``<role>.txt`` plus optional ``<role>.json`` with a threshold."""
    path = model_dir / f"{role}.txt"
    booster = lgb.Booster(model_file=str(path))
    meta_path = model_dir / f"{role}.json"
    meta = json.loads(meta_path.read_text()) if meta_path.exists() else {}
    return LoadedModel(
        role,
        str(meta.get("version", "local")),
        booster,
        float(meta.get("threshold", 0.5)),
        tuple(booster.feature_name()),
    )


class ModelStore:
    def __init__(self, model_name: str, aliases: dict[str, str], model_dir: str | None, refresh_seconds: float):
        self.model_name = model_name
        self.aliases = aliases  # role -> registry alias
        self.model_dir = Path(model_dir) if model_dir else None
        self.refresh_seconds = refresh_seconds
        self._models: dict[str, LoadedModel] = {}
        self._published: set[tuple[str, str]] = set()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    def get(self, role: str) -> LoadedModel | None:
        return self._models.get(role)

    def info(self) -> dict:
        return {r: {"version": m.version, "threshold": m.threshold} for r, m in self._models.items()}

    def refresh(self) -> None:
        use_registry = bool(os.getenv("MLFLOW_TRACKING_URI"))
        for role, alias in self.aliases.items():
            try:
                if use_registry:
                    current = self._models.get(role)
                    if current is not None and current.version == self._registry_version(alias):
                        continue
                    model = load_from_registry(self.model_name, alias, role)
                elif self.model_dir and (self.model_dir / f"{role}.txt").exists():
                    if role in self._models:
                        continue
                    model = load_from_dir(self.model_dir, role)
                else:
                    continue
            except Exception as exc:  # registry unavailable or alias not set yet
                log.warning("could not load %s model (%s): %s", role, alias, exc)
                continue
            if tuple(model.feature_names) != tuple(FEATURE_NAMES):
                log.error("%s v%s feature mismatch; keeping previous model", role, model.version)
                continue
            self._models[role] = model
            log.info("loaded %s model v%s threshold=%.4f", role, model.version, model.threshold)
            self._publish_info()

    def _publish_info(self) -> None:
        current = {(role, m.version) for role, m in self._models.items()}
        for role, version in self._published - current:
            MODEL_INFO.labels(role=role, version=version).set(0)
        for role, version in current:
            MODEL_INFO.labels(role=role, version=version).set(1)
        self._published = current

    def _registry_version(self, alias: str) -> str | None:
        import mlflow

        try:
            return str(mlflow.MlflowClient().get_model_version_by_alias(self.model_name, alias).version)
        except Exception:
            return None

    def start(self) -> None:
        self.refresh()
        if self.refresh_seconds > 0:
            self._thread = threading.Thread(target=self._loop, daemon=True, name="model-refresh")
            self._thread.start()

    def stop(self) -> None:
        self._stop.set()

    def _loop(self) -> None:
        while not self._stop.wait(self.refresh_seconds):
            self.refresh()
