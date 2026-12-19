"""Static checks that keep monitoring config consistent across Compose and Kubernetes."""

import json
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]


def k8s_prometheus_config() -> dict:
    docs = yaml.safe_load_all((ROOT / "k8s/prometheus.yaml").read_text())
    return next(d for d in docs if d and d.get("kind") == "ConfigMap")["data"]


def test_k8s_alert_rules_match_compose():
    compose = yaml.safe_load((ROOT / "monitoring/prometheus/alerts.yml").read_text())
    assert yaml.safe_load(k8s_prometheus_config()["alerts.yml"]) == compose


def test_both_prometheus_configs_load_the_rules():
    compose = yaml.safe_load((ROOT / "monitoring/prometheus/prometheus.yml").read_text())
    k8s = yaml.safe_load(k8s_prometheus_config()["prometheus.yml"])
    assert compose["rule_files"] == k8s["rule_files"] == ["/etc/prometheus/alerts.yml"]


def test_every_alert_has_severity_summary_and_runbook():
    rules = yaml.safe_load((ROOT / "monitoring/prometheus/alerts.yml").read_text())
    alerts = [r for g in rules["groups"] for r in g["rules"]]
    runbook = (ROOT / "docs/runbook.md").read_text()
    assert alerts
    for r in alerts:
        assert r["labels"]["severity"] in {"page", "ticket"}, r["alert"]
        assert r["annotations"]["summary"], r["alert"]
        anchor = r["annotations"]["runbook_url"].rsplit("#", 1)[1]
        assert f"## {r['alert']}" in runbook and anchor == r["alert"].lower(), r["alert"]


def test_dashboard_is_generated_from_script():
    """The committed dashboard must match scripts/build_dashboard.py output."""
    import runpy

    path = ROOT / "monitoring/grafana/dashboards/fraud.json"
    before = path.read_text()
    try:
        runpy.run_path(str(ROOT / "scripts/build_dashboard.py"), run_name="__main__")
        assert json.loads(path.read_text()) == json.loads(before)
    finally:
        path.write_text(before)
