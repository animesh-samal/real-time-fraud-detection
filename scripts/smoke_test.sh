#!/usr/bin/env bash
# Boot the real serving image against Redis with a freshly trained model, score a transaction,
# and, when k6 is installed, run a short load test with the same p95 < 100 ms threshold.
# Needs Docker, a Redis on localhost:6379 and the training extra installed (pip install -e ".[training]").
set -euo pipefail
cd "$(dirname "$0")/.."

IMAGE=${IMAGE:-fraud-serving:smoke}
MODELS=$(mktemp -d)
trap 'docker rm -f fraud-smoke >/dev/null 2>&1 || true' EXIT

echo "--- train a small champion"
python -m fraud.training.train --rows 100000 --profile baseline --no-mlflow --out "$MODELS"
cp "$MODELS/baseline.txt" "$MODELS/champion.txt"
python - "$MODELS" <<'EOF'
import json, sys, pathlib
d = pathlib.Path(sys.argv[1])
m = json.loads((d / "baseline_metrics.json").read_text())
(d / "champion.json").write_text(json.dumps({"version": "smoke", "threshold": m["decision_threshold"]}))
EOF
chmod -R a+rX "$MODELS"

echo "--- build and start $IMAGE"
docker build -q -f docker/python.Dockerfile --build-arg EXTRAS=serving -t "$IMAGE" .
docker run -d --name fraud-smoke --network host \
  -e REDIS_URL=redis://localhost:6379/0 -e MODEL_DIR=/models -e MODEL_REFRESH_SECONDS=0 \
  -v "$MODELS:/models:ro" "$IMAGE" \
  uvicorn fraud.serving.app:app --host 127.0.0.1 --port 8000 >/dev/null

for _ in $(seq 60); do
  curl -fs localhost:8000/readyz >/dev/null && break
  sleep 1
done
curl -fs localhost:8000/readyz || { docker logs fraud-smoke; exit 1; }
echo

echo "--- score"
TX='{"tx_id": "smoke-1", "ts": '"$(date +%s)"', "type": "TRANSFER", "amount": 181.0,
     "name_orig": "C1", "old_balance_orig": 181.0, "new_balance_orig": 0.0,
     "name_dest": "C2", "old_balance_dest": 0.0, "new_balance_dest": 0.0}'
BODY=$(curl -fs localhost:8000/score?explain=true -H 'content-type: application/json' -d "$TX")
echo "$BODY"
python - "$BODY" <<'EOF'
import json, sys
r = json.loads(sys.argv[1])
assert r["model_version"] == "smoke" and 0.0 <= r["score"] <= 1.0, r
assert isinstance(r["reasons"], list), r
EOF

BATCH=$(curl -fs localhost:8000/score/batch -H 'content-type: application/json' -d "{\"transactions\": [$TX, $TX]}")
python -c 'import json, sys; r = json.loads(sys.argv[1])["results"]; assert len(r) == 2 and r[0]["score"] == r[1]["score"], r' "$BATCH"

STATUS=$(curl -s -o /dev/null -w '%{http_code}' localhost:8000/score -H 'content-type: application/json' -d '{"tx_id": "x"}')
[ "$STATUS" = 422 ] || { echo "expected 422 for an invalid request, got $STATUS"; exit 1; }
curl -fs localhost:8000/metrics | grep -q 'fraud_score_requests_total{status="ok"}' \
  || { echo "metrics endpoint is missing request counters"; exit 1; }
if command -v k6 >/dev/null; then
  echo "--- latency gate: k6 at ${SMOKE_RATE:-200} events/s for ${SMOKE_DURATION:-20s}, p95 must stay under 100 ms"
  python loadtest/make_payloads.py --n 5000 >/dev/null
  (cd loadtest && K6_NO_USAGE_REPORT=true RATE=${SMOKE_RATE:-200} DURATION=${SMOKE_DURATION:-20s} VUS=20 MAX_VUS=100 \
    k6 run --quiet score.js)
else
  echo "--- k6 not installed; skipping the latency gate"
fi
echo "--- smoke test passed"
