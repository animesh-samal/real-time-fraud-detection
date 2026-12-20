#!/usr/bin/env bash
# Create a kind cluster, build and load images, deploy the platform.
set -euo pipefail
cd "$(dirname "$0")/.."

CLUSTER=fraud
IMAGES=(fraud-serving fraud-training fraud-producer fraud-spark fraud-mlflow)

kind get clusters | grep -qx "$CLUSTER" || kind create cluster --config k8s/kind-config.yaml

# The HorizontalPodAutoscaler needs CPU metrics. Managed clusters ship metrics-server; kind
# does not, and its kubelets use self-signed certificates, hence --kubelet-insecure-tls.
METRICS_SERVER_VERSION=${METRICS_SERVER_VERSION:-v0.9.2}
if ! kubectl -n kube-system get deploy metrics-server >/dev/null 2>&1; then
  kubectl apply -f "https://github.com/kubernetes-sigs/metrics-server/releases/download/${METRICS_SERVER_VERSION}/components.yaml"
  kubectl -n kube-system patch deployment metrics-server --type=json \
    -p '[{"op": "add", "path": "/spec/template/spec/containers/0/args/-", "value": "--kubelet-insecure-tls"}]'
fi

docker build -f docker/python.Dockerfile --build-arg EXTRAS=serving -t fraud-serving:dev .
docker build -f docker/python.Dockerfile --build-arg EXTRAS=training -t fraud-training:dev .
docker build -f docker/python.Dockerfile --build-arg EXTRAS=producer -t fraud-producer:dev .
docker build -f docker/spark.Dockerfile -t fraud-spark:dev .
docker build -f docker/mlflow.Dockerfile -t fraud-mlflow:dev .
for img in "${IMAGES[@]}"; do kind load docker-image "$img:dev" --name "$CLUSTER"; done

kubectl apply -f k8s/namespace.yaml
kubectl -n fraud create configmap grafana-dashboards --from-file=monitoring/grafana/dashboards --dry-run=client -o yaml | kubectl apply -f -
kubectl -n fraud create configmap grafana-datasources \
  --from-file=monitoring/grafana/provisioning/datasources --dry-run=client -o yaml | kubectl apply -f -
kubectl -n fraud create configmap grafana-providers \
  --from-file=monitoring/grafana/provisioning/dashboards --dry-run=client -o yaml | kubectl apply -f -
kubectl apply -k k8s

kubectl -n fraud wait --for=condition=complete job/train-models --timeout=20m
kubectl -n fraud rollout status deploy/scoring --timeout=5m
echo "Scoring: http://localhost:8000  Grafana: http://localhost:3000  MLflow: http://localhost:5000  Prometheus: http://localhost:9090"
