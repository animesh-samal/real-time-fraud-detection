# One image definition for the Python services; EXTRAS selects the dependency set.
FROM python:3.12-slim AS base
ARG EXTRAS=serving
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 \
    MLFLOW_DISABLE_TELEMETRY=true DO_NOT_TRACK=true MLFLOW_DISABLE_AGENT_HINT=1 GIT_PYTHON_REFRESH=quiet
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY pyproject.toml README.md ./
COPY src ./src
RUN pip install ".[${EXTRAS}]"
RUN useradd --uid 10001 --create-home app && chown -R app /app
USER app
