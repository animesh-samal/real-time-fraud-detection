# Common tasks. Run `make help` for the list.
.DEFAULT_GOAL := help
PY ?= python

help:  ## Show this help
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  %-10s %s\n", $$1, $$2}'

install:  ## Install the package with every extra, for development
	$(PY) -m pip install -e ".[serving,training,producer,dev]"

lint:  ## Lint and format check
	ruff check src tests
	ruff format --check src tests
	mypy src

test:  ## Run the unit tests with coverage
	$(PY) -m pytest -q --cov --cov-report=term-missing

check: lint test  ## Also validate manifests and alert rules (needs kubectl, kubeconform, promtool)
	kubectl kustomize k8s | kubeconform -strict -summary -
	promtool check rules monitoring/prometheus/alerts.yml
	cd monitoring/prometheus && promtool test rules alerts.test.yml
	$(PY) scripts/dashboard_queries.py > /tmp/dashboard-rules.yml
	promtool check rules /tmp/dashboard-rules.yml

smoke:  ## Build the serving image and score a transaction against it (needs Docker and Redis on :6379)
	./scripts/smoke_test.sh

up:  ## Start the full stack with Docker Compose
	docker compose up -d --build

down:  ## Stop the stack and delete its volumes
	docker compose down -v

loadtest:  ## k6 load test against the running stack (RATE=500 DURATION=2m)
	$(PY) loadtest/make_payloads.py
	K6_RATE=$${RATE:-500} K6_DURATION=$${DURATION:-2m} docker compose --profile loadtest run --rm --no-deps k6

promote:  ## Promote the challenger to champion
	docker compose run --rm trainer python -m fraud.training.promote

rollback:  ## Restore the previous champion
	docker compose run --rm trainer python -m fraud.training.promote --rollback

dashboard:  ## Regenerate the Grafana dashboard JSON
	$(PY) scripts/build_dashboard.py

generate:  ## Rebuild every generated file: dashboard JSON, field guide HTML, sales site
	$(PY) scripts/build_dashboard.py
	$(PY) docs/_src/build.py
	$(PY) site/_src/build.py

kind:  ## Deploy to a local kind cluster
	./scripts/kind-up.sh

.PHONY: help install lint test check smoke up down loadtest promote rollback dashboard generate kind
