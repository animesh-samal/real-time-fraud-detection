---
title: MLflow and the Discipline of MLOps
part: 3
subtitle: Experiments you can reproduce, models you can find, and releases you can undo
minutes: 50
learn: explain what MLOps is and which problems it solves; use MLflow tracking (experiments, runs, params, metrics, artifacts); log a model with a signature; use the model registry with versions, tags and aliases; follow how the scoring service hot-swaps models and how promote.py promotes and rolls back; know how the MLflow server is configured
---

## The notebook graveyard

Every data scientist has lived this. Three months ago someone trained a model that worked well. Which data did they use? Which parameters? Was it `model_final_v2_REAL.pkl` or `model_final_v3.pkl` that went to production? Is the one in production even the one in the shared folder? Nobody knows, the person has left, and the notebook does not run any more.

**MLOps** (machine learning operations) is the set of practices that prevents this, borrowing from DevOps (Chapter 20 onwards): version everything, automate training and deployment, test models before release, monitor them after, and make every step reproducible and reversible. Google's 2015 paper "Hidden Technical Debt in Machine Learning Systems" famously showed that the model code is a small box in the middle of a much larger system of data pipelines, configuration, serving and monitoring. This whole book is, in a sense, about that larger system.

:::figure The ML lifecycle this platform automates
<svg viewBox="0 0 720 200" width="720">
<g font-family="Inter, sans-serif" font-size="12" font-weight="700" text-anchor="middle">
<g fill="#fff">
<rect x="10" y="70" width="120" height="56" rx="12" fill="#d97706"/>
<rect x="152" y="70" width="120" height="56" rx="12" fill="#d97706"/>
<rect x="294" y="70" width="120" height="56" rx="12" fill="#7c3aed"/>
<rect x="436" y="70" width="120" height="56" rx="12" fill="#e11d48"/>
<rect x="578" y="70" width="130" height="56" rx="12" fill="#0284c7"/>
</g>
<g fill="#fff"><text x="70" y="94">data and</text><text x="70" y="110">features</text><text x="212" y="94">train and</text><text x="212" y="110">evaluate</text><text x="354" y="94">register</text><text x="354" y="110">version</text><text x="496" y="94">deploy as</text><text x="496" y="110">shadow</text><text x="643" y="94">monitor,</text><text x="643" y="110">promote</text></g>
<g stroke="#94a3b8" stroke-width="2"><line x1="130" y1="98" x2="152" y2="98"/><line x1="272" y1="98" x2="294" y2="98"/><line x1="414" y1="98" x2="436" y2="98"/><line x1="556" y1="98" x2="578" y2="98"/></g>
<path d="M643 126 C643 180 70 180 70 126" fill="none" stroke="#94a3b8" stroke-width="2" stroke-dasharray="6 5"/>
<text x="356" y="172" font-weight="400" fill="#64748b">retrain when data or fraud patterns change</text>
<text x="356" y="40" font-weight="400" fill="#64748b">MLflow covers the middle three boxes: tracking, registry, and model loading</text>
</g>
</svg>
:::

## MLflow in one page

**MLflow** was released by Databricks in 2018 and is now the most widely used open-source MLOps tool (part of the Linux Foundation since 2020). It has a few components; we use two:

- **Tracking.** Record every training run: its **parameters** (inputs like `num_leaves`), **metrics** (outputs like `test_pr_auc`), **artifacts** (files: the model, plots, JSON) and **tags**. Runs are grouped into **experiments**. A web UI lets you sort, compare and plot runs.
- **Model Registry.** A catalogue of named models (`fraud-lgbm`), each with numbered **versions** (1, 2, 3...). Versions carry **tags** and can be given **aliases** (`champion`, `challenger`), movable pointers that applications use instead of hard-coded version numbers.

Other components (MLflow Projects, model serving, LLM tracing and evaluation) exist but are not needed here.

## The server

```dockerfile file=docker/mlflow.Dockerfile
CMD ["mlflow", "server", "--host", "0.0.0.0", "--port", "5000", \
     "--backend-store-uri", "sqlite:////mlflow/mlflow.db", "--artifacts-destination", "/mlflow/artifacts", \
     "--serve-artifacts", "--allowed-hosts", "*"]
```

- `--backend-store-uri sqlite:////mlflow/mlflow.db`: runs, params, metrics and the registry live in a SQLite database file. (Four slashes: `sqlite:///` plus the absolute path `/mlflow/mlflow.db`.) In production you would use PostgreSQL or MySQL.
- `--artifacts-destination /mlflow/artifacts` with `--serve-artifacts`: model files are stored on the server's disk and clients upload and download them *through* the server over HTTP. Clients need no direct access to storage. In production the destination would be S3, Azure Blob or GCS.
- The `mlflow-data` Docker volume keeps both across restarts.

Clients find the server through one environment variable, `MLFLOW_TRACKING_URI=http://mlflow:5000`, set for every Python service in Compose.

## Tracking a run

`log_to_mlflow` in `train.py` is a compact tour of the tracking API:

```python file=src/fraud/training/train.py
mlflow.set_experiment(args.experiment)
with mlflow.start_run(run_name=f"lgbm-{args.profile}") as run:
    mlflow.log_params(info["params"])
    mlflow.log_params({"profile": args.profile, "target_recall": args.target_recall, ...})
    mlflow.log_metrics({f"test_{k}": float(v) for k, v in asdict(result).items()})
    mlflow.log_metrics({"imbalance_ratio": info["imbalance_ratio"], "decision_threshold": info["decision_threshold"]})
    mlflow.log_dict(importance, "feature_importance.json")
    mlflow.log_dict({"feature_names": FEATURE_NAMES, "threshold": info["decision_threshold"]}, "serving.json")
```

- `set_experiment` selects (or creates) the experiment `fraud-detection`.
- `with mlflow.start_run(...) as run:` opens a run; the `with` block guarantees the run is marked finished (or failed, on an exception) when the block ends. This is a **context manager**, the same idea as `with open(...)`.
- `log_params` records a dictionary of inputs; `log_metrics` a dictionary of numeric outputs. `asdict(result)` converts the `EvalResult` **dataclass** into a dictionary, and the dict comprehension prefixes every key with `test_`.
- `log_dict` writes a dictionary as a JSON artifact.
- `log_text(card, "model_card.md")` stores a **model card**: a one-page Markdown summary of what the model is for, what data it saw, how it scored on the held-out period, and its known limits. `model_card()` in `train.py` fills it in from the run's own numbers, so it can never drift from them. Model cards come from a 2019 Google paper and are now a common expectation in regulated industries such as banking, where a model risk team must sign off before a model makes decisions. Open any run's **Artifacts** tab to read its card.

### Logging the model with a signature

```python file=src/fraud/training/train.py
example = pd.DataFrame(np.zeros((1, len(FEATURE_NAMES))), columns=FEATURE_NAMES)
model_info = mlflow.lightgbm.log_model(
    booster,
    name="model",
    input_example=example,
    signature=infer_signature(example, np.array([0.0])),
    registered_model_name=args.model_name if args.register else None,
)
```

`mlflow.lightgbm.log_model` saves the booster in MLflow's standard **model format**: the model file plus an `MLmodel` description, the Python environment needed to load it, and a **signature**. The signature (inferred from an example input of 21 named columns and an example output) documents exactly what the model expects, so tools can validate inputs. `registered_model_name` additionally creates a new version in the registry, in the same call.

### Tags and aliases

```python file=src/fraud/training/train.py
version = str(model_info.registered_model_version)
client = mlflow.MlflowClient()
client.set_model_version_tag(args.model_name, version, "threshold", str(info["decision_threshold"]))
client.set_model_version_tag(args.model_name, version, "precision_at_recall", f"{result.precision_at_recall:.4f}")
client.set_model_version_tag(args.model_name, version, "run_id", run.info.run_id)
for alias in args.alias:
    client.set_registered_model_alias(args.model_name, alias, version)
```

`MlflowClient` is the lower-level API for the registry. The version gets three **tags**: the decision threshold (so the API applies the threshold chosen on validation together with the model it belongs to), the test precision (so promotion can check it), and the run id (so anyone can trace the version back to its parameters and metrics). Then the requested aliases are pointed at this version.

:::key Why aliases instead of version numbers?
The scoring service is configured with *alias names* (`champion`, `challenger`), never version numbers. Releasing a new model means moving an alias, a single database update. No configuration change, no redeploy, no restart. MLflow 2.9 introduced aliases to replace the older fixed "stages" (Staging, Production, Archived), which allowed only one model per stage.
:::

## Loading and hot-swapping in the API

```python file=src/fraud/serving/models.py
def load_from_registry(model_name: str, alias: str, role: str) -> LoadedModel:
    import mlflow

    client = mlflow.MlflowClient()
    mv = client.get_model_version_by_alias(model_name, alias)
    local = Path(mlflow.artifacts.download_artifacts(artifact_uri=f"models:/{model_name}/{mv.version}"))
    booster = lgb.Booster(model_file=str(_find_model_file(local)))
    threshold = float(mv.tags.get("threshold", 0.5))
    return LoadedModel(role, str(mv.version), booster, threshold, tuple(booster.feature_name()))
```

- `get_model_version_by_alias` resolves `champion` to a version, for example 3.
- `models:/fraud-lgbm/3` is an MLflow **model URI**; `download_artifacts` fetches the files to a local temporary folder through the server.
- The LightGBM model file is found and loaded directly with `lgb.Booster(model_file=...)`, avoiding MLflow's heavier generic loading path.
- `mv.tags.get("threshold", 0.5)` reads the threshold tag, with a default.
- `import mlflow` *inside* the function is a deliberate **lazy import**: the module still works (with a local model directory) where MLflow is not installed, and startup is faster.

`ModelStore` runs `refresh()` in a **background thread** every `MODEL_REFRESH_SECONDS` (15 in Compose, 30 in Kubernetes):

```python file=src/fraud/serving/models.py
def _loop(self) -> None:
    while not self._stop.wait(self.refresh_seconds):
        self.refresh()
```

`threading.Event.wait(timeout)` sleeps up to `timeout` seconds and returns `False`, unless `stop()` sets the event, in which case it returns `True` immediately and the loop ends. It is a neat idiom for "repeat every N seconds until told to stop". For each role, `refresh` asks the registry which version the alias points to; if it differs from the loaded one, it downloads and loads the new model, checks the feature names (Chapter 14), and swaps it in with a single dictionary assignment, `self._models[role] = model`. Requests in flight finish with the old model; the next request gets the new one. That is a **zero-downtime model release**.

The simulation shows the whole cycle: train versions, move aliases, and watch the serving replicas pick up the change.

[[sim:registry]]

## Promotion and rollback

```python file=src/fraud/training/promote.py
def promote(client: mlflow.MlflowClient, model_name: str, min_precision: float = 0.0) -> str:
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
```

1. Find the challenger and check its quality gate (optional `--min-precision`). `raise SystemExit("message")` prints the message and exits with a non-zero status, failing any script or CI job that called it.
2. If the challenger already *is* the champion, stop. This makes promotion **idempotent**: running it twice has the same effect as running it once. Without this check, a second run would copy the new champion into `previous-champion` and silently destroy the rollback target.
3. Remember the current champion under the alias `previous-champion`. `_version` returns `None` on the first-ever promotion, when no champion exists.
4. Point `champion` at the challenger's version. Within 15 to 30 seconds, every scoring replica serves it.

**Rollback** is the same operation in reverse, and has its own flag: `python -m fraud.training.promote --rollback` points `champion` back at `previous-champion` and keeps the version it replaced as the new `previous-champion`, so a rollback can itself be undone. After a promotion, champion and challenger point to the same version until a new challenger is trained. The scoring service notices this and pauses the shadow comparison (Chapter 18) instead of reporting a meaningless 0% disagreement.

## Try it on the platform

:::try Promote, observe, roll back
1. Open MLflow at [localhost:5000](http://localhost:5000). Under **Experiments → fraud-detection**, select two runs (`lgbm-baseline`, `lgbm-deep`) and click **Compare**. Look at parameters side by side and plot `test_pr_auc`.
2. Under **Models → fraud-lgbm**, note which version has the `champion` alias and which `challenger`. Click a version to see its tags.
3. Check what the API is serving: `curl -s localhost:8000/models`.
4. Promote: `docker compose run --rm trainer python -m fraud.training.promote`. Watch the output line `champion: vX -> vY`.
5. Repeat `curl -s localhost:8000/models` every few seconds. Within 15 seconds the champion version changes, with no restart. In Grafana, the **Loaded models** table shows the switch.
6. Run the promotion again: it prints `nothing to do`. Then roll back with `docker compose run --rm trainer python -m fraud.training.promote --rollback` and watch `/models` again. The same move is possible by hand in the MLflow UI by editing the version's aliases.
:::

## Summary

- MLOps makes ML reproducible, automated and reversible; the model is a small part of the system.
- MLflow tracking records params, metrics, artifacts and tags per run, grouped in experiments.
- `log_model` stores a model in a standard format with a signature; the registry gives it versions, tags and aliases.
- The server here uses SQLite and a local artifact store served over HTTP; production would use a real database and object storage.
- The API resolves aliases, loads models in a background thread and swaps them atomically: zero-downtime releases.
- `promote.py` moves `champion` to the challenger after a quality gate, is safe to run twice, and keeps `previous-champion` for one-step rollback with `--rollback`.

## Watch

[[video:iY55ihGcsOM|What Is MLOps?|MATLAB|English|short]]
[[video:VokAGy8C6K4|Introduction to MLflow|Krish Naik|English (Indian)|medium]]
[[video:bDflB17YUNc|MLflow Crash Course: Model Registry and Model Deployment|DagsHub|English|long]]
[[video:qIBacmPg1qY|End to End Data Science Projects with MLflow and DagsHub|Krish Naik Hindi|Hindi|long]]
[[video:_Ox2Ft0xumE|MLflow Full Course|datageekrj|English|long]]

## Certification

[[cert:Databricks Certified Machine Learning Associate|Databricks|https://www.databricks.com/learn/certification/machine-learning-associate|MLflow tracking and the model registry are core exam topics, since Databricks created MLflow.]]
[[cert:AWS Certified Machine Learning Engineer, Associate|Amazon Web Services|https://aws.amazon.com/certification/certified-machine-learning-engineer-associate/|Covers model registries, deployment strategies and monitoring with AWS SageMaker; the concepts mirror this chapter.]]

## Exercises

:::exercise Param, metric, artifact or tag?
Classify each: (a) `num_leaves = 31`; (b) `test_pr_auc = 0.87`; (c) `feature_importance.json`; (d) `threshold = 0.62` on a model version; (e) the trained model file.
???
(a) Parameter. (b) Metric. (c) Artifact. (d) Model version tag. (e) Artifact, logged as an MLflow model and registered as a version.
:::

:::exercise How long until it is live?
`MODEL_REFRESH_SECONDS` is 15 and model download plus load takes 2 seconds. After `promote.py` finishes, what is the longest time until every replica serves the new champion? What happens to requests during the switch?
???
At most about 17 seconds: a replica may have just finished a refresh and waits up to 15 seconds for the next, then takes 2 seconds to load. Requests are never interrupted: they keep using the old model until the dictionary entry is replaced, and the swap itself is instantaneous. Different replicas may switch at slightly different moments.
:::

:::exercise Why tag the threshold?
Why does the API read the decision threshold from a version tag instead of from an environment variable?
???
The threshold belongs to a specific model: it was chosen on that model's validation scores, and a different model's scores have a different distribution. Storing it on the version guarantees that whenever an alias moves, the matching threshold moves with it. An environment variable would need a separate change and redeploy, and could easily get out of sync.
:::

:::exercise Why idempotent?
An operator runs `promote` and, unsure whether it worked, runs it again. Trace what the aliases would be after the second run if `promote` had no "already champion" check. Champion was v4, challenger is v5.
???
First run: `previous-champion = v4`, `champion = v5`. Second run without the check: it reads champion v5 and writes `previous-champion = v5`, then sets `champion = v5` again. The rollback target v4 is gone, and `--rollback` would "restore" v5. With the check, the second run returns `nothing to do` and v4 stays recoverable. Operations people retry under stress, so any command that changes production state should be safe to repeat.
:::

:::exercise Lazy imports
`load_from_registry` imports `mlflow` inside the function. Give two benefits and one drawback.
???
Benefits: the serving package can run without MLflow installed when using a local model directory (tests use this), and importing the module is faster. Drawback: an import error (MLflow missing or broken) shows up only when the function is first called, at run time, rather than at startup; also, the import statement is hidden from someone scanning the top of the file.
:::
