# Runbook

What to do when an alert from `monitoring/prometheus/alerts.yml` fires. Commands assume the Kubernetes deployment (`-n fraud`); for Docker Compose, use `docker compose logs <service>` and `docker compose exec`.

Severity `page` means act now: decisions are slow, failing or missing. Severity `ticket` means look within working hours: decisions are being made, but something is drifting.

## ScoringLatencyHigh

p95 scoring latency has been above the 100 ms target for 5 minutes.

1. Grafana, **Service latency** panel: is the feature fetch p95 high (Redis) or is inference high (model)?
2. Feature fetch high: `kubectl -n fraud top pod -l app=redis` and `kubectl -n fraud exec deploy/redis -- redis-cli info stats | grep instantaneous_ops`. Redis is single-threaded; sustained high CPU means it is saturated.
3. Inference high: did a model just change? `curl -s localhost:8000/models`. A deeper challenger promoted to champion is the usual cause; roll back with `python -m fraud.training.promote --rollback`.
4. Neither: the pods are CPU-bound. `kubectl -n fraud get hpa scoring`; if it is at `maxReplicas`, raise it. If it shows `<unknown>`, metrics-server is missing (see the Field Guide, chapter 21).

## ScoringErrorRateHigh

More than 1% of scoring requests have failed for 5 minutes.

1. Which status? Grafana, **Throughput**, or query `sum(rate(fraud_score_requests_total{status!="ok"}[5m])) by (status)`.
2. `no_model`: see ChampionModelMissing.
3. `feature_error`: Redis is down or timing out. `kubectl -n fraud get pod -l app=redis`, then `kubectl -n fraud logs deploy/scoring | grep "feature fetch failed"`.
4. `unauthorized`: a caller is sending a wrong or missing API key. Check `SCORING_API_KEY` on the bridge and on the scoring pods match.

## ChampionModelMissing

No scoring pod has reported a loaded champion for 2 minutes. Pods without a champion fail readiness, so they receive no traffic.

1. `kubectl -n fraud logs deploy/scoring | grep -i "could not load"` shows the registry error.
2. Is MLflow up? `kubectl -n fraud get pod -l app=mlflow`.
3. Does the alias exist? In the MLflow UI, **Models, fraud-lgbm**, look for `champion`. If it is missing, promote a challenger or point the alias at a known good version.
4. A log line `feature mismatch; keeping previous model` means the registered model was trained on a different feature set from the one the service computes. Retrain with the current code.

## PipelineStalled

Transactions are being produced, but none have been scored for 3 minutes.

1. Is the bridge running? `kubectl -n fraud get pod -l app=bridge` and its logs.
2. Can it reach the API? Grafana, **Throughput**: a rising `bridge error` line means the API rejects or times out; see ScoringErrorRateHigh.
3. Is it consuming? `kubectl -n fraud exec statefulset/redpanda -- rpk group describe scorer-bridge` shows lag per partition. Growing lag with a healthy bridge means it is too slow; raise `CONCURRENCY` or add scoring replicas.

## FeaturesStale

The streaming job has not written features to Redis for over 2 minutes while transactions are still being scored. Scoring keeps working, but every account looks new: velocity and spend features are empty, so fraud that the model catches through them is missed. Treat as urgent.

1. Is the Spark job running? `kubectl -n fraud get pod -l app=spark-features` and `kubectl -n fraud logs deploy/spark-features --tail=100`.
2. A query that died shows a stack trace in the logs. A malformed message is no longer a cause (the job drops them); look for Redis connection errors or out-of-memory.
3. Restart: `kubectl -n fraud rollout restart deploy/spark-features`. It resumes from its checkpoint, so no events are lost while it catches up; watch `fraud_feature_age_seconds` fall.
4. Spark UI (port 4040) shows the input rate against the processing rate. If processing is slower than input, the job is under-provisioned.

## FraudRateSpike

The share of transactions flagged as fraud is more than 3 times its 6-hour baseline, for 10 minutes. Either an attack is under way or something upstream changed.

1. Concentrated? Look at the `scores` topic for the flagged transactions: one merchant, one account range or one transaction type suggests a real attack. Hand it to the fraud operations team.
2. Spread evenly? Suspect the inputs: a producer change (new field formats, a currency or unit change in `amount`) or a feature outage (Redis emptied after a restart makes every account look new). Check `kubectl -n fraud logs deploy/spark-features`.
3. Did the model change in the last hour? Roll back if so.

## ShadowDisagreementHigh

The challenger has disagreed with the champion on more than 5% of events for 15 minutes. Nothing is broken: the champion still decides. Do not promote this challenger until the difference is understood.

1. Grafana, **Shadow disagreement rate** split by champion decision: is the challenger more aggressive (flags what the champion passes) or more lenient?
2. Compare offline metrics of the two versions in MLflow, and read each version's `model_card.md`.

## BridgeMalformedMessages

The Kafka bridge is skipping messages that are not transaction JSON. The Spark job drops the same messages, so features are unaffected, but those transactions are not scored.

1. `kubectl -n fraud logs deploy/bridge | grep "skipping malformed"` gives the offsets.
2. Read one: `kubectl -n fraud exec statefulset/redpanda -- rpk topic consume transactions --offset <offset> --num 1`.
3. Fix the producer that wrote it. The bridge does not need a restart.
