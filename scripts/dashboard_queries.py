"""Print every Grafana dashboard query as a Prometheus rule file, so promtool can syntax-check them.

    python scripts/dashboard_queries.py > /tmp/dashboard-rules.yml
    promtool check rules /tmp/dashboard-rules.yml
"""

import json
from pathlib import Path

dashboard = Path(__file__).resolve().parents[1] / "monitoring/grafana/dashboards/fraud.json"
exprs = [t["expr"] for p in json.loads(dashboard.read_text())["panels"] for t in p.get("targets", [])]
print("groups:\n  - name: dashboard-queries\n    rules:")
for i, expr in enumerate(exprs):
    print(f"      - record: dashboard:query_{i}\n        expr: {json.dumps(expr)}")
