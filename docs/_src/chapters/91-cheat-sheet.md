---
title: Command Cheat Sheet
part: 6
subtitle: Every command you need to run, inspect and debug the platform, on one page
minutes: 10
learn: find the right command for any task on the platform without searching the chapters
---

## Start, stop, reset

| Task | Command |
|---|---|
| Start everything | `docker compose up -d` |
| Watch services come up | `docker compose ps` |
| Follow logs of a service | `docker compose logs -f scoring` |
| Stop, keep data | `docker compose down` |
| Stop and delete all data (full reset) | `docker compose down -v` |
| Change the producer's rate | `PRODUCER_RATE=500 docker compose up -d producer` |

## URLs

| Service | Compose and kind |
|---|---|
| Scoring API docs | [localhost:8000/docs](http://localhost:8000/docs) |
| Grafana | [localhost:3000](http://localhost:3000) |
| MLflow | [localhost:5000](http://localhost:5000) |
| Prometheus | [localhost:9090](http://localhost:9090) |
| Spark UI (Compose only) | [localhost:4040](http://localhost:4040) |

## Scoring API

```bash
# score one payment
curl -s localhost:8000/score -H 'content-type: application/json' -d '{
  "tx_id": "t1", "ts": '"$(date +%s)"', "type": "TRANSFER", "amount": 181.0,
  "name_orig": "C1", "old_balance_orig": 181.0, "new_balance_orig": 0.0,
  "name_dest": "C2", "old_balance_dest": 0.0, "new_balance_dest": 0.0}'

curl -s localhost:8000/healthz      # alive?
curl -s localhost:8000/readyz       # model loaded and Redis reachable?
curl -s localhost:8000/models       # champion and challenger versions and thresholds
curl -s localhost:8000/metrics | grep fraud_
```

## Kafka (Redpanda)

```bash
docker compose exec redpanda rpk topic list
docker compose exec redpanda rpk topic describe transactions
docker compose exec redpanda rpk topic consume transactions -n 3
docker compose exec redpanda rpk topic consume scores -n 3
docker compose exec redpanda rpk group describe scorer-bridge   # consumer lag per partition
```

## Redis

```bash
docker compose exec redis redis-cli
# inside redis-cli:
DBSIZE
SCAN 0 MATCH f:orig:* COUNT 100
HGETALL f:orig:<account>:m
TTL f:orig:<account>:m
HTTL f:orig:<account>:m FIELDS 1 <bucket>
INFO memory
```

## Models and MLflow

```bash
# promote the challenger to champion (keeps previous-champion; safe to repeat)
docker compose run --rm trainer python -m fraud.training.promote
# roll back to previous-champion
docker compose run --rm trainer python -m fraud.training.promote --rollback

# train and register a new challenger
docker compose run --rm trainer python -m fraud.training.train \
  --rows 300000 --profile deep --register --alias challenger --out /tmp/artifacts

# train locally without MLflow
pip install -e ".[training]"
python -m fraud.training.train --rows 200000 --no-mlflow
```

## Tests and quality

```bash
pip install -e ".[serving,training,producer,dev]"
ruff check src tests
pytest -q
pytest tests/test_features.py -k offline_matches_online -v
```

## Load testing

```bash
pip install -e . && python loadtest/make_payloads.py
K6_RATE=500 K6_DURATION=2m docker compose --profile loadtest run --rm --no-deps k6
```

## Kubernetes (kind)

```bash
./scripts/kind-up.sh                                  # create cluster, build, load, deploy
kubectl -n fraud get pods,svc,deploy,hpa,job
kubectl -n fraud logs -f deploy/scoring
kubectl -n fraud describe pod <pod>
kubectl -n fraud rollout restart deploy/scoring
kubectl -n fraud exec -it deploy/redis -- redis-cli
kind delete cluster --name fraud                      # remove everything
```

## Useful PromQL

```text
sum(rate(fraud_score_requests_total{status="ok"}[1m]))
histogram_quantile(0.95, sum(rate(fraud_score_latency_seconds_bucket[1m])) by (le))
sum(rate(fraud_predictions_total{decision="fraud"}[5m])) by (role) / sum(rate(fraud_predictions_total[5m])) by (role)
sum(rate(fraud_shadow_disagreements_total[5m])) / sum(rate(fraud_shadow_comparisons_total[5m]))
```

## Rebuilding this book

```bash
pip install markdown pygments
python docs/_src/build.py            # regenerate the website in docs/
node docs/_src/make_pdf.mjs          # regenerate the PDF (needs Node and Playwright)
```
