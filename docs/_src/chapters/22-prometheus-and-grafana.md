---
title: Monitoring with Prometheus and Grafana
part: 5
subtitle: Counting everything, asking questions in PromQL, and seeing the platform breathe
minutes: 55
learn: explain why monitoring matters and the pull model; use the four metric types (counter, gauge, histogram, summary) and labels, and avoid cardinality explosions; read metrics.py and the multiprocess setup; write PromQL with rate, sum by, and histogram_quantile; understand service discovery in Kubernetes; read the Grafana dashboard and its provisioning; read and unit-test alerting rules
---

## You cannot fix what you cannot see

At 2 a.m. a payment processor calls: "your fraud checks are slow". Is it the API? Redis? Did a new model ship? Did traffic triple? Without monitoring, you are guessing. With it, you open a dashboard and see that p95 latency rose at 01:40, exactly when the challenger was promoted, and that inference latency doubled. Rollback, done in five minutes.

**Monitoring** means collecting numbers about a running system over time and looking at them (dashboards) or having machines look at them (alerts). The wider term **observability** groups three kinds of signals: **metrics** (numbers over time, this chapter), **logs** (text events) and **traces** (the path of one request through many services). Metrics are the cheapest and the first thing to set up.

A useful checklist for any service is Google's **four golden signals**: **latency**, **traffic**, **errors** and **saturation**. Our dashboard covers all four, plus the ML-specific ones: fraud rate and model disagreement.

## Prometheus

In 2012, engineers at SoundCloud who had worked at Google missed Google's internal monitoring system (Borgmon) and built an open-source equivalent: **Prometheus**. It joined the CNCF in 2016 as the second project after Kubernetes, and is now the standard metrics system of the cloud native world.

Its design in four points:

1. **Pull model.** Each application exposes its current metric values as plain text at an HTTP endpoint, usually `/metrics`. Prometheus **scrapes** every target on a schedule (every 5 seconds here) and stores the samples. Apps do not need to know where Prometheus is, and a target that stops answering is itself a signal (`up == 0`).
2. **Time series with labels.** Each series is a metric name plus a set of key-value **labels**, for example `fraud_predictions_total{role="champion", decision="fraud"}`.
3. **A time-series database** built in, optimised for appending numbers and querying ranges.
4. **PromQL**, a query language for slicing and aggregating series.

```yaml file=monitoring/prometheus/prometheus.yml
global:
  scrape_interval: 5s
  evaluation_interval: 5s

scrape_configs:
  - job_name: scoring
    static_configs: [{ targets: ["scoring:8000"] }]
  - job_name: producer
    static_configs: [{ targets: ["producer:8001"] }]
  - job_name: bridge
    static_configs: [{ targets: ["bridge:8002"] }]
```

In Compose, the targets are listed statically by service name. Each sample Prometheus stores gets a `job` label (and an `instance` label with the address) automatically.

## The four metric types

| Type | What it is | Our examples |
|---|---|---|
| **Counter** | a number that only goes up (resets to 0 on restart) | requests, predictions, disagreements, events produced |
| **Gauge** | a number that goes up and down | which model version is loaded |
| **Histogram** | counts of observations in predefined buckets, plus their sum and count | latency, scores, score deltas |
| **Summary** | client-computed quantiles | not used: they cannot be aggregated across processes |

You almost never care about a counter's raw value ("12 million requests since start"); you care about its **rate** ("500 per second"). Prometheus computes rates from counters and handles restarts.

**Histograms** are how you get percentiles. The application does not store every latency; it counts how many observations fell at or below each bucket boundary. From those counts, Prometheus estimates any quantile later, and you can **add histograms from many pods together**, which is impossible with pre-computed percentiles.

## Instrumenting the code

```python file=src/fraud/serving/metrics.py
LATENCY_BUCKETS = (0.001, 0.0025, 0.005, 0.0075, 0.01, 0.015, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 1.0)

REQUESTS = Counter("fraud_score_requests_total", "Scoring requests", ["status"])
LATENCY = Histogram(
    "fraud_score_latency_seconds", "End-to-end scoring latency inside the service", buckets=LATENCY_BUCKETS
)
PREDICTIONS = Counter("fraud_predictions_total", "Predictions by model role and decision", ["role", "decision"])
SHADOW_DISAGREEMENTS = Counter(
    "fraud_shadow_disagreements_total", "Events where champion and challenger decisions differ", ["champion_decision"]
)
MODEL_INFO = Gauge(
    "fraud_model_info", "Loaded model version per role", ["role", "version"], multiprocess_mode="livemax"
)
```

- Names follow conventions: a `fraud_` prefix, base units (**seconds**, not milliseconds), `_total` for counters.
- The third argument lists **label names**. Code then picks label values: `m.REQUESTS.labels(status="ok").inc()`, `m.LATENCY.observe(0.012)`.
- The latency buckets are chosen around what matters: fine-grained from 1 ms to 100 ms (the target), coarse above. Percentile estimates are only as precise as the buckets around them.
- `MODEL_INFO` is the "info gauge" pattern: the value is 1 for the version currently loaded (0 for one just replaced), and the interesting data is in the labels. The dashboard's **Loaded models** table reads it.

:::warn Cardinality: the classic Prometheus mistake
Every unique combination of label values is a separate time series that Prometheus stores. `status` has 3 values, `role` × `decision` has 4: tiny. Now imagine adding a `tx_id` or `account` label: millions of series, and Prometheus runs out of memory. **Never put unbounded values (IDs, emails, timestamps, raw amounts) in labels.** Per-transaction details belong in logs or in the `scores` Kafka topic.
:::

### Two workers, one set of numbers

The API runs two uvicorn worker processes. Each has its own counters in memory; a scrape would reach only one of them, at random. The `prometheus_client` library's **multiprocess mode** solves this: when `PROMETHEUS_MULTIPROC_DIR` is set, each process writes its metrics to files in that directory, and the `/metrics` handler aggregates all files:

```python file=src/fraud/serving/app.py
@app.get("/metrics")
async def prometheus_metrics() -> Response:
    if os.getenv("PROMETHEUS_MULTIPROC_DIR"):
        # Several uvicorn workers: aggregate their metric files.
        registry = CollectorRegistry()
        multiprocess.MultiProcessCollector(registry)
        return Response(generate_latest(registry), media_type=CONTENT_TYPE_LATEST)
    return Response(generate_latest(), media_type=CONTENT_TYPE_LATEST)
```

The directory must be empty at startup, which is why it is a tmpfs in Compose and an in-memory emptyDir in Kubernetes (Chapters 20 and 21). `multiprocess_mode="livemax"` tells the collector how to combine a gauge across processes: take the maximum over live processes.

The producer and bridge are single processes, so they simply call `start_http_server(port)` from `prometheus_client`, which serves `/metrics` from a background thread on ports 8001 and 8002.

## PromQL in five patterns

Open Prometheus at `localhost:9090` and try each of these as you read.

**1. Rate of a counter.** Events per second, averaged over the last minute:

```text
rate(fraud_score_requests_total{status="ok"}[1m])
```

`[1m]` selects a **range** of samples; `rate()` computes the per-second increase over it, correcting for counter resets.

**2. Aggregate with sum and by.** Total across all pods and workers, then split by a label:

```text
sum(rate(fraud_predictions_total[5m])) by (role)
```

**3. Ratios.** Fraction of the champion's predictions that are fraud: the **flag rate**.

```text
sum(rate(fraud_predictions_total{role="champion",decision="fraud"}[5m]))
  / sum(rate(fraud_predictions_total{role="champion"}[5m]))
```

**4. Percentiles from histograms.** p95 latency:

```text
histogram_quantile(0.95, sum(rate(fraud_score_latency_seconds_bucket[1m])) by (le))
```

Read it inside out: take the per-second rate of each bucket counter, sum over all instances **keeping the `le` label** (the bucket boundary, "less than or equal"), then estimate the 95th percentile by interpolating within the right bucket.

**5. Group by more than one label.** Inference p95 per model:

```text
histogram_quantile(0.95, sum(rate(fraud_model_inference_seconds_bucket[1m])) by (le, role))
```

Explore how buckets turn into percentiles:

[[sim:prometheus]]

## Service discovery in Kubernetes

Static targets do not work when pods come and go. In Kubernetes, Prometheus asks the API server for the list of pods and keeps it up to date:

```yaml file=k8s/prometheus.yaml
- job_name: pods
  kubernetes_sd_configs:
    - role: pod
      namespaces: { names: [fraud] }
  relabel_configs:
    - source_labels: [__meta_kubernetes_pod_annotation_prometheus_io_scrape]
      action: keep
      regex: "true"
    - source_labels: [__address__, __meta_kubernetes_pod_annotation_prometheus_io_port]
      action: replace
      regex: ([^:]+)(?::\d+)?;(\d+)
      replacement: $1:$2
      target_label: __address__
```

`kubernetes_sd_configs` discovers every pod in the `fraud` namespace. **Relabelling** rules then filter and rewrite: keep only pods annotated `prometheus.io/scrape: "true"` (the annotation in Chapter 21's Deployment), and build the scrape address from the pod IP and the `prometheus.io/port` annotation using a regular expression. Further rules copy the pod's `app` label into `job` and the pod name into `pod`. A ServiceAccount, Role and RoleBinding in the same file give Prometheus permission to list pods: Kubernetes **RBAC** at work.

## Grafana

Prometheus has a basic query UI, but dashboards are **Grafana**'s job. Grafana (Torkel Ödegaard, 2014) connects to many data sources, Prometheus among them, and turns queries into panels: time series, single stats, tables, heatmaps.

### Provisioning: dashboards as code

Clicking dashboards together by hand is fine for exploring, but then they live only in Grafana's database. This project **provisions** Grafana from files at startup:

```yaml file=monitoring/grafana/provisioning/datasources/prometheus.yml
apiVersion: 1
datasources:
  - name: Prometheus
    uid: prometheus
    type: prometheus
    access: proxy
    url: http://prometheus:9090
    isDefault: true
```

```yaml file=monitoring/grafana/provisioning/dashboards/dashboards.yml
apiVersion: 1
providers:
  - name: fraud
    folder: Fraud
    type: file
    options:
      path: /var/lib/grafana/dashboards
```

The first file creates the Prometheus data source; `access: proxy` means Grafana's server makes the queries, not your browser. The second tells Grafana to load every dashboard JSON file from a folder, where Compose mounts `monitoring/grafana/dashboards/fraud.json`. Dashboards are reviewed in pull requests like code. Compose also enables anonymous admin access and sets the fraud dashboard as the home page, convenient for a local demo and unsafe for anything shared.

### The fraud dashboard, panel by panel

| Panel | Query idea | Golden signal |
|---|---|---|
| Scored events / s | `sum(rate(fraud_score_requests_total{status="ok"}[1m]))` | traffic |
| p95 service latency | `histogram_quantile(0.95, ... fraud_score_latency_seconds_bucket ...)` | latency |
| Flagged as fraud (champion) | fraud predictions ÷ all champion predictions | ML behaviour |
| Champion / challenger disagreement | disagreements ÷ comparisons | ML behaviour |
| Throughput | scored, produced (`producer_events_total`), bridged (`bridge_events_total`), and errors (`status!="ok"`) | traffic, errors |
| Service latency | p50, p95, p99 of the service, p95 of the Redis fetch, and p95 event age (event time to decision, so Kafka and bridge queueing show up too) | latency, saturation |
| Fraud rate by model | the flag rate, `by (role)` | ML behaviour |
| Shadow disagreement rate | overall and split by champion decision | ML behaviour |
| Inference latency p95 | `by (le, role)` | latency |
| Score delta | p50 and p95 of the absolute score difference | ML behaviour |
| Loaded models | `max(fraud_model_info) by (role, version)` | deployment state |
| Live precision and recall | confusion-matrix counters from the bridge, `increase(...[1h])` ratios by model version | ML correctness (replay only) |

Comparing the **produced**, **bridged** and **scored** lines on the Throughput panel is a quick health check of the whole pipeline: if production exceeds scoring for long, a backlog is growing in Kafka.

## Alerting rules

Dashboards need a human looking. **Alerting rules** evaluate PromQL continuously and fire when a condition holds for a while. The platform's rules live in `monitoring/prometheus/alerts.yml`:

```yaml file=monitoring/prometheus/alerts.yml
- alert: ScoringLatencyHigh
  expr: histogram_quantile(0.95, sum(rate(fraud_score_latency_seconds_bucket[5m])) by (le)) > 0.1
  for: 5m
  labels: { severity: page }
  annotations:
    summary: Scoring p95 latency is above the 100 ms target
```

- `expr` is ordinary PromQL. The alert is **pending** while it is true and **firing** once it has stayed true for the whole `for` duration, so a single slow scrape does not wake anyone.
- `labels.severity` says how urgent it is. Here `page` means a person should act now; `ticket` means look at it during working hours.
- `annotations` are the human-readable message, and can include the value: `{{ $value | humanizeDuration }}`.
- `runbook_url` points to the alert's section of `docs/runbook.md`: what the alert means, what to check first and how to fix it. An alert that pages someone at 3 a.m. without saying what to do next is half an alert. A test checks that every rule has a runbook section.

| Alert | Fires when | Severity |
|---|---|---|
| ScoringLatencyHigh | p95 above 100 ms for 5 minutes | page |
| ScoringErrorRateHigh | over 1% of requests fail for 5 minutes | page |
| ChampionModelMissing | no pod reports a loaded champion for 2 minutes | page |
| PipelineStalled | transactions are produced but none scored for 3 minutes | page |
| FeaturesStale | Spark has not written features for over 2 minutes while scoring continues | page |
| FraudRateSpike | flag rate over 3× its 6-hour baseline for 10 minutes | ticket |
| ShadowDisagreementHigh | challenger disagrees on over 5% of events for 15 minutes | ticket |
| BridgeMalformedMessages | the bridge is skipping bad messages | ticket |

`FeaturesStale` guards the quietest failure in the system. If the Spark job stops, scoring carries on, every request succeeds, and latency even improves; but every account now has empty rolling windows and looks brand new, so exactly the velocity patterns the model relies on go unseen. The job writes a heartbeat key to Redis after each micro-batch, the scoring service exports its age as `fraud_feature_age_seconds`, and the rule fires only while traffic is flowing, so an idle stream does not page anyone.

`ChampionModelMissing` uses `absent(...)`, which returns a value only when *no* series matches. That is the standard way to alert on something that has stopped reporting, since a missing series makes an ordinary comparison return nothing, and nothing never fires.

Rules are code, so they have **unit tests**. `monitoring/prometheus/alerts.test.yml` feeds synthetic series into the rules and states which alerts must fire at which minute; `promtool test rules alerts.test.yml` runs them, and CI does so on every push (Chapter 23). Firing alerts also appear in the **Firing alerts** table at the bottom of the Grafana dashboard, which reads Prometheus's built-in `ALERTS` series.

Prometheus only *evaluates* rules. Routing them to Slack, email or PagerDuty, grouping related alerts and silencing them during maintenance is the job of **Alertmanager**, a separate component this project does not run. Adding it is a natural next step.

## Try it on the platform

:::try Ask the platform questions
1. Look at raw metrics: `curl -s localhost:8000/metrics | grep fraud_predictions_total`. Then `curl -s localhost:8000/metrics | grep fraud_score_latency_seconds_bucket` and read the cumulative bucket counts.
2. Open Prometheus at [localhost:9090](http://localhost:9090) → **Status → Targets**: all three jobs should be **UP**. Stop the bridge (`docker compose stop bridge`), refresh, and watch it go DOWN. Start it again.
3. In the Prometheus query box, run each of the five PromQL patterns above, switching between the **Table** and **Graph** tabs.
4. Write your own query: the error ratio, `sum(rate(fraud_score_requests_total{status!="ok"}[5m])) / sum(rate(fraud_score_requests_total[5m]))`.
5. Open Grafana at [localhost:3000](http://localhost:3000). Edit any panel (hover, press **e**) to see its query. Then stop Redis for 30 seconds and watch the error line on the Throughput panel, then start it again.
:::

## Summary

- Monitor the four golden signals (latency, traffic, errors, saturation) plus ML behaviour (flag rate, disagreement).
- Prometheus pulls metrics from `/metrics` endpoints, stores labelled time series and answers PromQL.
- Counters go up, gauges go up and down, histograms bucket observations so percentiles can be computed and aggregated later.
- Keep label cardinality bounded; never label by ID.
- Multiprocess mode aggregates metrics across uvicorn workers via files in an empty directory.
- `rate`, `sum by`, ratios and `histogram_quantile(..., by (le))` cover most real queries.
- Kubernetes service discovery plus relabelling finds pods by annotation; Grafana is provisioned from files, so dashboards are code.

## Watch

[[video:h4Sl21AKiDg|How Prometheus Monitoring works|TechWorld with Nana|English|20 min]]
[[video:Fpw4Rwpb160|Grafana and Prometheus Tutorial: Create a Complete Dashboard|Rayan Slim|English|medium]]

## Certification

[[cert:Prometheus Certified Associate (PCA)|CNCF and The Linux Foundation|https://training.linuxfoundation.org/certification/prometheus-certified-associate/|Covers metric types, instrumentation, PromQL, service discovery, alerting and dashboards: this chapter, examined.]]

:::note About Grafana certification
Grafana Labs does not run an official professional certification comparable to the PCA at the time of writing; third-party courses offer certificates of completion. The PCA is the recognised credential for this part of the stack, and Grafana's own free learning paths are good preparation for using the tool.
:::

## Exercises

:::exercise Pick the type
Which metric type would you use for: (a) number of Kafka messages consumed; (b) current Kafka consumer lag; (c) time to fetch features from Redis; (d) number of models currently loaded?
???
(a) Counter. (b) Gauge: lag goes up and down. (c) Histogram, so you can compute percentiles across pods. (d) Gauge.
:::

:::exercise Cardinality budget
A teammate proposes adding labels `type` (5 values) and `amount_bucket` (10 values) to `fraud_predictions_total`, which already has `role` (2) and `decision` (2). How many series is that per scrape target? Is it acceptable? What about adding `name_orig`?
???
2 × 2 × 5 × 10 = 200 series per target, which is perfectly fine. Adding `name_orig` multiplies that by the number of accounts (millions): unacceptable. Per-account analysis belongs in the `scores` topic or a data warehouse.
:::

:::exercise Write PromQL
Write queries for: (a) the challenger's flag rate over 5 minutes; (b) the p99 Redis feature-fetch latency; (c) how many events per second the producer sends but the bridge does not score.
???
(a) `sum(rate(fraud_predictions_total{role="challenger",decision="fraud"}[5m])) / sum(rate(fraud_predictions_total{role="challenger"}[5m]))`
(b) `histogram_quantile(0.99, sum(rate(fraud_feature_fetch_seconds_bucket[1m])) by (le))`
(c) `sum(rate(producer_events_total[1m])) - sum(rate(bridge_events_total{status="ok"}[1m]))`
:::

:::exercise Why not average latency?
Why does the dashboard compute percentiles from histograms rather than dividing `fraud_score_latency_seconds_sum` by `_count`?
???
Sum divided by count gives the average latency, which hides the slow tail (Chapter 19). It is still useful as a quick trend line, but percentiles tell you what the slowest 5% or 1% of payments experience, which is what the 100 ms target is about.
:::

:::exercise Design an alert
Write a Prometheus alerting rule that fires if the champion's flag rate is more than three times its normal value of 0.2% for 10 minutes. Why might such an alert matter?
???
```yaml
groups:
  - name: fraud
    rules:
      - alert: FraudFlagRateHigh
        expr: |
          sum(rate(fraud_predictions_total{role="champion",decision="fraud"}[5m]))
            / sum(rate(fraud_predictions_total{role="champion"}[5m])) > 0.006
        for: 10m
        labels: { severity: page }
        annotations:
          summary: "Champion is flagging {{ $value | humanizePercentage }} of payments"
```
A sudden jump means either a real fraud attack or a broken model or feature (for example Redis returning empty features after a restart, or a bad promotion). Either way, someone must look before the review team is flooded or customers are blocked.
:::
