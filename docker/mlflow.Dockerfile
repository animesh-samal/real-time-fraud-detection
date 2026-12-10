FROM python:3.12-slim
ENV PIP_NO_CACHE_DIR=1 MLFLOW_DISABLE_TELEMETRY=true DO_NOT_TRACK=true
RUN pip install mlflow==3.18.1
RUN useradd --uid 10001 --create-home mlflow && mkdir -p /mlflow && chown mlflow /mlflow
USER mlflow
EXPOSE 5000
CMD ["mlflow", "server", "--host", "0.0.0.0", "--port", "5000", \
     "--backend-store-uri", "sqlite:////mlflow/mlflow.db", "--artifacts-destination", "/mlflow/artifacts", \
     "--serve-artifacts", "--allowed-hosts", "*"]
