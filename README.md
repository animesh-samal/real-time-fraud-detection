# Cardinel

[![CI](https://github.com/animesh-samal/real-time-fraud-detection/actions/workflows/ci.yml/badge.svg)](https://github.com/animesh-samal/real-time-fraud-detection/actions/workflows/ci.yml)
![Python 3.12+](https://img.shields.io/badge/python-3.12%2B-blue)
![License: MIT](https://img.shields.io/badge/license-MIT-green)

Real-time fraud decisioning platform.

Event-driven fraud scoring for card transactions. Transactions stream through Kafka, Spark Structured Streaming maintains rolling spend and velocity features in Redis, and a FastAPI service scores each event with an in-memory LightGBM model. A challenger model runs in shadow beside the champion, and Prometheus and Grafana track throughput, latency, fraud rate and model disagreement.

Product, sales and brand materials (overview, solution brief, value case, security overview, FAQ, pitch deck, one-pager and brand guidelines) are a static website in [`site/`](site/README.md); open `site/index.html`.

New to the stack? The [Cardinel Field Guide](docs/README.md) is an interactive textbook that teaches every technology in this repository through its own code. Open `docs/index.html` or read the [PDF](docs/fraud-platform-field-guide.pdf).

## Architecture

```
Producer ──▶ Kafka (Redpanda) ──▶ Spark Structured Streaming ──▶ Redis (bucket aggregates)
                  │                                                    │
                  ▼                                                    ▼
             Scoring bridge ──────────────▶ FastAPI scoring service ◀──┘
                                             champion (decides)
                                             challenger (shadow)
                                                   │
                     MLflow registry ──────────────┤ hot reload by alias
                                                   ▼
                                       Prometheus ──▶ Grafana
```

| Component | Role |
|---|---|
| Producer | Replays PaySim or PaySim-like synthetic transactions into Kafka at a set rate |
| Spark Structured Streaming | Aggregates spend and count per payer and payee in 1-minute and 1-hour buckets, writes to Redis |
| Scoring service | Reads buckets from Redis in one round trip, builds 1h and 24h features, scores with LightGBM; optional SHAP risk drivers |
| Scoring bridge | Consumes Kafka, calls the API, publishes scores; at-least-once delivery and a clean drain on shutdown |
| Shadow deployment | Challenger scores the same features after the response is sent; disagreement and latency are exported |
| MLflow | Tracks runs, registers models, serves them by alias (`champion`, `challenger`) |
| Prometheus and Grafana | Throughput, latency, fraud rate, shadow comparison, live precision and recall on labelled replay; eight tested alert rules |

## Design decisions

- **One feature definition for training and serving.** `src/fraud/features.py` defines the windows and the point-in-time rule once. Training computes it offline with a vectorised implementation; serving computes it from Redis buckets. Tests check that both paths return identical values, including a run of the Spark job's own aggregation through Redis.
- **Point-in-time correctness.** An event only sees buckets that closed before it. The event itself and anything in the open bucket are excluded, so training features never include information from the future, and the online path tolerates up to one bucket of streaming lag.
- **Time-based splits.** Models are validated and tested on transactions that occur after the training period. The decision threshold is chosen on validation data at the target recall, then reported on the held-out test period.
- **Alerts as tested code.** Rules for the 100 ms latency target, error rate, a missing champion, a stalled pipeline, stale streaming features, fraud-rate spikes and shadow disagreement live in `monitoring/prometheus/alerts.yml`, with `promtool` unit tests that run in CI. Each alert links to its section of the [runbook](docs/runbook.md).
- **Shadow scoring off the request path.** The challenger runs as a post-response task, so it adds no latency to callers.
- **Zero-downtime promotion and rollback.** Scoring pods poll the registry and swap models when an alias moves. `python -m fraud.training.promote` moves `champion` to the current challenger and keeps the old version as `previous-champion`; `--rollback` restores it. Shadow comparison pauses while both aliases point at the same version.

## Results

Measured in this repository's Docker Compose stack on a single 4 vCPU host.

| Metric | Value |
|---|---|
| Precision at 80% recall (champion, held-out last 20% of time) | 0.77 |
| PR-AUC | 0.87 |
| Class imbalance | 1:668 |
| Training data | 1M synthetic PaySim-like transactions |
| Scoring latency at 500 events/s, k6, 60 s | p95 48 ms, p99 92 ms, 0 errors |
| Scoring latency at 800 events/s, k6, 60 s | p95 186 ms (over the 100 ms target on this host) |
| Scoring throughput, one worker, 10,000 events | 454 events/s one request per event; 4,386 events/s via `/score/batch` in batches of 100 |

Latency runs had the full stack on the same host, including Spark and 200 events/s of live Kafka traffic. The throughput comparison used one uvicorn worker and a local Redis, without Kafka or Spark. Model metrics come from synthetic data and will differ on the public PaySim dataset.

## Quick start

Requirements: Docker with Compose. Run `make help` for shortcuts to every command below.

```bash
docker compose up -d --build
```

On first start the trainer registers a champion and a challenger in MLflow (a few minutes), then the producer starts streaming.

| Service | URL |
|---|---|
| Scoring API | http://localhost:8000/docs |
| Grafana | http://localhost:3000 |
| MLflow | http://localhost:5000 |
| Prometheus | http://localhost:9090 |
| Spark UI | http://localhost:4040 |

Score a transaction:

```bash
curl -s localhost:8000/score -H 'content-type: application/json' -d '{
  "tx_id": "t1", "ts": '"$(date +%s)"', "type": "TRANSFER", "amount": 181.0,
  "name_orig": "C1", "old_balance_orig": 181.0, "new_balance_orig": 0.0,
  "name_dest": "C2", "old_balance_dest": 0.0, "new_balance_dest": 0.0}'
```

| Endpoint | Purpose |
|---|---|
| `POST /score` | Score one transaction |
| `POST /score?explain=true` | Also return the top risk drivers (LightGBM SHAP); about 1.5 ms extra, so opt-in |
| `POST /score/batch` | Score up to 1,000 transactions in one call; the bridge sends batches of `SCORING_BATCH_SIZE` (100) |
| `GET /models`, `/healthz`, `/readyz`, `/metrics` | Loaded versions, probes, Prometheus metrics |

Set `SCORING_API_KEY` to require `Authorization: Bearer <key>` on the scoring endpoints; the bridge and the k6 test send it when the same variable is set. Request bodies over 1 MB are rejected with 413 before parsing (`MAX_BODY_BYTES`); a full batch of 1,000 events is about 270 KB.

Load test:

```bash
pip install -e . && python loadtest/make_payloads.py
K6_RATE=500 K6_DURATION=2m docker compose --profile loadtest run --rm --no-deps k6
```

Promote the challenger, or roll back to the previous champion:

```bash
docker compose run --rm trainer python -m fraud.training.promote
docker compose run --rm trainer python -m fraud.training.promote --rollback
```

Promotion is idempotent: running it again leaves the rollback target intact.

## Kubernetes (kind)

```bash
./scripts/kind-up.sh
```

Creates a kind cluster with metrics-server (for the autoscaler), builds and loads the images, and applies `k8s/` with Kustomize. The scoring Deployment runs two replicas behind a Service with a CPU-based HorizontalPodAutoscaler and a PodDisruptionBudget, uses startup, readiness and liveness probes and a preStop drain for zero-error rollouts, and runs as non-root with all capabilities dropped. Prometheus discovers pods through annotations. The same ports as Compose are mapped to localhost.

## Training

```bash
pip install -e ".[training]"
python -m fraud.paysim --rows 1000000 --out data/transactions.parquet
python -m fraud.training.train --data data/transactions.parquet --no-mlflow
```

Each run writes the model file, its metrics and a model card (intended use, data, held-out evaluation, limitations) to `--out`, and logs the card to MLflow. To use the public PaySim dataset, pass its CSV to `--data`; columns are mapped automatically. With `MLFLOW_TRACKING_URI` set, add `--register --alias challenger` to register the model.

## CI

| Job | Checks |
|---|---|
| test | ruff, format, mypy and pytest with an 85% coverage floor, on Python 3.12 and 3.13 |
| manifests | Kubernetes schema (kubeconform), alert rules and their unit tests, dashboard PromQL (promtool), Compose file, generated files (dashboard, field guide, site) match their sources |
| smoke | Builds the serving image, boots it against Redis, scores a transaction, then holds 200 events/s with k6 under the 100 ms p95 target |
| spark | Runs the streaming job's aggregation and checks every feature, read back through Redis, against the training features |
| images | Builds all five images; pushes to GHCR on `main` |
| register-model | On `main`: trains, applies a minimum-precision gate and registers a challenger. Set the `MLFLOW_TRACKING_URI` secret to use a shared MLflow server |

## Tests

```bash
pip install -e ".[serving,training,producer,dev]"
make check      # lint, types, tests with coverage, manifests and alert rules
make generate   # rebuild the dashboard JSON, field guide HTML and site after editing their sources
pre-commit install  # optional: run ruff, mypy and the dashboard generator on every commit
```

About 60 tests and 88% line coverage: feature parity between training, Spark and serving, point-in-time correctness, the API and shadow path, the Kafka bridge's delivery guarantees, and the full train, register, serve and promote flow through MLflow. `make check` needs kubectl, kubeconform and promtool on the PATH; `make lint test` runs the Python checks alone.

## Limitations

- Models are trained on synthetic PaySim-like data; precision and recall on real payments are unknown.
- Labels arrive with the replayed event, so live precision and recall assume instant chargebacks. Real labels lag by weeks.
- The Kubernetes manifests are schema-checked in CI but have not been load-tested on a cluster; the latency figures above come from Docker Compose.
- One Redis instance holds all online features; there is no replication or failover.
- p95 latency exceeds the 100 ms target at 800 events/s on a single 4 vCPU host; higher rates need more hosts or replicas.

## Repository layout

```
src/fraud/
  features.py              feature definitions, online and offline
  paysim.py                PaySim loader and synthetic generator
  producer.py              Kafka producer
  streaming/feature_job.py Spark Structured Streaming job
  streaming/redis_sink.py  Redis writer
  training/train.py        training, evaluation, MLflow registration
  training/promote.py      challenger promotion and rollback
  serving/app.py           FastAPI scoring service
  serving/consumer.py      Kafka to scoring API bridge
docker/                    Dockerfiles
k8s/                       Kubernetes manifests (Kustomize) and kind config
monitoring/                Prometheus config and alert rules, Grafana provisioning and dashboard
loadtest/                  k6 script and payload generator
tests/                     unit and integration tests
docs/                      Field Guide (website and PDF) and the on-call runbook
site/                      Cardinel sales site
scripts/                   smoke test, kind setup, dashboard generator
```

## License

MIT, see [LICENSE](LICENSE).
