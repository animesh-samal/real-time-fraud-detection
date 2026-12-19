"""Generates monitoring/grafana/dashboards/fraud.json. Run after editing panels."""

import json
from pathlib import Path

DS = {"type": "prometheus", "uid": "prometheus"}
panels = []
_id = 0


def panel(kind, title, targets, x, y, w, h, unit=None, **extra):
    global _id
    _id += 1
    p = {
        "id": _id,
        "type": kind,
        "title": title,
        "datasource": DS,
        "gridPos": {"x": x, "y": y, "w": w, "h": h},
        "targets": [{"refId": chr(65 + i), "datasource": DS, "expr": e, "legendFormat": lf} for i, (e, lf) in enumerate(targets)],
        "fieldConfig": {"defaults": {"unit": unit} if unit else {}, "overrides": []},
        "options": {},
    }
    if kind == "stat":
        p["options"] = {"reduceOptions": {"calcs": ["lastNotNull"]}, "colorMode": "value", "graphMode": "area"}
    if kind == "timeseries":
        p["options"] = {"legend": {"displayMode": "list", "placement": "bottom"}, "tooltip": {"mode": "multi"}}
    p.update(extra)
    panels.append(p)


def thresholds(*steps):
    return {"mode": "absolute", "steps": [{"color": c, "value": v} for v, c in steps]}


q_rate = 'sum(rate(fraud_score_requests_total{status="ok"}[1m]))'
q_p95 = "histogram_quantile(0.95, sum(rate(fraud_score_latency_seconds_bucket[1m])) by (le))"
q_fraud = 'sum(rate(fraud_predictions_total{role="champion",decision="fraud"}[5m])) / sum(rate(fraud_predictions_total{role="champion"}[5m]))'
q_dis = "sum(rate(fraud_shadow_disagreements_total[5m])) / sum(rate(fraud_shadow_comparisons_total[5m]))"

panel("stat", "Scored events / s", [(q_rate, "")], 0, 0, 6, 4, "reqps")
panels[-1]["fieldConfig"]["defaults"].update(decimals=0, color={"mode": "fixed", "fixedColor": "blue"})
panel("stat", "p95 service latency", [(q_p95, "")], 6, 0, 6, 4, "s")
panels[-1]["fieldConfig"]["defaults"]["thresholds"] = thresholds((None, "green"), (0.05, "yellow"), (0.1, "red"))
panel("stat", "Flagged as fraud (champion)", [(q_fraud, "")], 12, 0, 6, 4, "percentunit")
panel("stat", "Champion / challenger disagreement", [(q_dis, "")], 18, 0, 3, 4, "percentunit")
panel("stat", "Feature age", [("min(fraud_feature_age_seconds)", "")], 21, 0, 3, 4, "s")
panels[-1]["fieldConfig"]["defaults"]["thresholds"] = thresholds((None, "green"), (60, "yellow"), (120, "red"))

panel("timeseries", "Throughput", [
    (q_rate, "scored"),
    ("sum(rate(producer_events_total[1m]))", "produced"),
    ('sum(rate(bridge_events_total{status="ok"}[1m]))', "bridged"),
    ('sum(rate(fraud_score_requests_total{status!="ok"}[1m]))', "errors"),
    ('sum(rate(bridge_events_total{status!="ok"}[1m])) by (status)', "bridge {{status}}"),
], 0, 4, 12, 8, "reqps")
panel("timeseries", "Service latency", [
    ("histogram_quantile(0.50, sum(rate(fraud_score_latency_seconds_bucket[1m])) by (le))", "p50"),
    (q_p95, "p95"),
    ("histogram_quantile(0.99, sum(rate(fraud_score_latency_seconds_bucket[1m])) by (le))", "p99"),
    ("histogram_quantile(0.95, sum(rate(fraud_feature_fetch_seconds_bucket[1m])) by (le))", "feature fetch p95"),
    ("histogram_quantile(0.95, sum(rate(fraud_event_age_seconds_bucket[1m])) by (le))", "event age p95 (event to decision)"),
    ("histogram_quantile(0.95, sum(rate(fraud_batch_latency_seconds_bucket[1m])) by (le))", "batch call p95"),
], 12, 4, 12, 8, "s")

panel("timeseries", "Fraud rate by model", [
    ('sum(rate(fraud_predictions_total{decision="fraud"}[5m])) by (role) / sum(rate(fraud_predictions_total[5m])) by (role)', "{{role}}"),
], 0, 12, 8, 8, "percentunit")
panel("timeseries", "Shadow disagreement rate", [
    (q_dis, "total"),
    ("sum(rate(fraud_shadow_disagreements_total[5m])) by (champion_decision) / ignoring(champion_decision) group_left sum(rate(fraud_shadow_comparisons_total[5m]))", "champion said {{champion_decision}}"),
], 8, 12, 8, 8, "percentunit")
panel("timeseries", "Inference latency p95: champion vs challenger", [
    ("histogram_quantile(0.95, sum(rate(fraud_model_inference_seconds_bucket[1m])) by (le, role))", "{{role}}"),
], 16, 12, 8, 8, "s")

panel("timeseries", "Score delta |challenger - champion|", [
    ("histogram_quantile(0.50, sum(rate(fraud_shadow_score_abs_delta_bucket[5m])) by (le))", "p50"),
    ("histogram_quantile(0.95, sum(rate(fraud_shadow_score_abs_delta_bucket[5m])) by (le))", "p95"),
], 0, 20, 12, 8)
panel("table", "Loaded models", [("max(fraud_model_info) by (role, version)", "")], 12, 20, 12, 8,
      transformations=[{"id": "labelsToFields", "options": {}}])
panels[-1]["targets"][0].update({"format": "table", "instant": True})

tp = 'sum(increase(bridge_outcomes_total{decision="fraud",label="fraud"}[1h])) by (model_version)'
panel("timeseries", "Live precision and recall by model version (labelled replay, 1h window)", [
    (f'{tp} / sum(increase(bridge_outcomes_total{{decision="fraud"}}[1h])) by (model_version)', "precision v{{model_version}}"),
    (f'{tp} / sum(increase(bridge_outcomes_total{{label="fraud"}}[1h])) by (model_version)', "recall v{{model_version}}"),
], 0, 28, 24, 8, "percentunit")

panel("table", "Firing alerts (monitoring/prometheus/alerts.yml)",
      [('max(ALERTS{alertstate="firing"}) by (alertname, severity)', "")], 0, 36, 24, 6,
      transformations=[{"id": "labelsToFields", "options": {}}])
panels[-1]["targets"][0].update({"format": "table", "instant": True})

dashboard = {
    "uid": "fraud-overview",
    "title": "Fraud detection",
    "tags": ["fraud"],
    "timezone": "browser",
    "refresh": "5s",
    "time": {"from": "now-30m", "to": "now"},
    "schemaVersion": 39,
    "version": 1,
    "panels": panels,
}
out = Path(__file__).resolve().parents[1] / "monitoring/grafana/dashboards/fraud.json"
out.write_text(json.dumps(dashboard, indent=2) + "\n")
print(f"wrote {out}")
