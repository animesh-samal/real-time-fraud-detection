# Real-Time Fraud Detection Platform

An event-driven fraud-scoring pipeline that streams synthetic card transactions (PaySim) through Kafka, computes rolling features with Spark Structured Streaming, and scores each event in real time with a LightGBM model served by FastAPI.

## Architecture

```
PaySim producer ──▶ Kafka (Redpanda) ──▶ Spark Structured Streaming ──▶ Redis (feature store)
                          │                                                  │
                          └──────────────▶ FastAPI scoring service ◀─────────┘
                                             │  champion model (LightGBM)
                                             │  challenger model (shadow)
                                             ▼
                                   Prometheus ──▶ Grafana
```

- **Ingestion:** a producer replays PaySim transactions into Kafka (Redpanda).
- **Feature computation:** Spark Structured Streaming computes rolling spend and velocity features over 1-hour and 24-hour windows and writes them to Redis.
- **Scoring:** a FastAPI service reads features from Redis and scores each event with an in-memory LightGBM model. Target: p95 latency under 100 ms, verified with k6 load tests.
- **Training and registry:** models are trained on point-in-time-correct features (no label leakage) and versioned in MLflow.
- **Shadow deployment:** a challenger model scores live traffic silently beside the champion; Grafana tracks disagreement rate and latency before promotion.
- **Ops:** every component is containerised and deployed to Kubernetes (kind). GitHub Actions runs tests, builds images and registers models. Prometheus and Grafana monitor throughput, latency and fraud rate.

## Tech stack

Kafka (Redpanda) · Spark Structured Streaming · Redis · LightGBM · MLflow · FastAPI · Docker · Kubernetes (kind) · Prometheus · Grafana · GitHub Actions · k6

## Status

Work in progress. Results (throughput, latency, precision at 80% recall) will be added as components land.

## License

MIT, see [LICENSE](LICENSE).
