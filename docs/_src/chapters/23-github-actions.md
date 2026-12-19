---
title: Continuous Integration with GitHub Actions
part: 5
subtitle: Every push tested, every image built, every model gated, automatically
minutes: 45
learn: explain continuous integration and delivery and why they matter for ML; read a workflow file (triggers, jobs, steps, needs, matrix, permissions, env, secrets, expressions); follow each job in ci.yml; understand GHCR publishing, build caching, artifacts and the model quality gate; trigger and debug runs
---

## Integrate continuously, or suffer at the end

In the 1990s, teams often developed features separately for months and then spent weeks in "integration hell" merging everything and discovering that nothing fitted together. **Continuous integration (CI)**, popularised by Extreme Programming and Martin Fowler's 2000 essay, flips this: everyone merges small changes frequently, and every change is **automatically built and tested**. Breakages are found within minutes, while the author still remembers what they changed.

**Continuous delivery (CD)** extends this: every change that passes CI produces a releasable artifact (an image, a package), and deployment becomes a routine, automated step. For ML systems there is a third dimension, sometimes called **continuous training**: retrain and evaluate models automatically, and refuse to register a model that is worse than a threshold.

This project's CI does all three in one workflow file.

## GitHub Actions in one picture

**GitHub Actions** (launched 2019) runs automation on GitHub's servers when things happen in a repository.

- A **workflow** is a YAML file in `.github/workflows/`. Ours is `ci.yml`.
- **Triggers** (`on:`) decide when it runs: a push, a pull request, a schedule, a manual button.
- A workflow has **jobs**. Each job runs on a fresh virtual machine (a **runner**, here `ubuntu-latest`). Jobs run in parallel unless one `needs` another.
- A job has **steps**, executed in order on the same machine. A step either runs shell commands (`run:`) or uses a reusable **action** (`uses:`), a packaged piece of automation published on GitHub.

:::figure The jobs of ci.yml and their dependencies
<svg viewBox="0 0 740 300" width="740">
<g font-family="Inter, sans-serif" font-size="12">
<rect x="10" y="112" width="120" height="56" rx="12" fill="#4f46e5"/><text x="70" y="136" text-anchor="middle" fill="#fff" font-weight="700">push / PR</text><text x="70" y="154" text-anchor="middle" fill="#e0e7ff">or manual</text>
<rect x="170" y="40" width="150" height="56" rx="12" fill="#0d9488"/><text x="245" y="64" text-anchor="middle" fill="#fff" font-weight="700">test (Python × 2)</text><text x="245" y="82" text-anchor="middle" fill="#ccfbf1">lint, format, pytest</text>
<rect x="170" y="200" width="150" height="56" rx="12" fill="#7c3aed"/><text x="245" y="224" text-anchor="middle" fill="#fff" font-weight="700">manifests</text><text x="245" y="242" text-anchor="middle" fill="#ede9fe">kubeconform, promtool</text>
<rect x="370" y="10" width="150" height="56" rx="12" fill="#0f766e"/><text x="445" y="34" text-anchor="middle" fill="#fff" font-weight="700">smoke</text><text x="445" y="52" text-anchor="middle" fill="#ccfbf1">boot image, score</text>
<rect x="370" y="84" width="150" height="56" rx="12" fill="#b45309"/><text x="445" y="108" text-anchor="middle" fill="#fff" font-weight="700">spark</text><text x="445" y="126" text-anchor="middle" fill="#fef3c7">Spark-to-Redis parity</text>
<rect x="370" y="158" width="150" height="56" rx="12" fill="#d97706"/><text x="445" y="182" text-anchor="middle" fill="#fff" font-weight="700">register-model</text><text x="445" y="200" text-anchor="middle" fill="#fef3c7">train, gate, register</text>
<rect x="570" y="112" width="160" height="56" rx="12" fill="#0284c7"/><text x="650" y="136" text-anchor="middle" fill="#fff" font-weight="700">images (× 5)</text><text x="650" y="154" text-anchor="middle" fill="#e0f2fe">build; push on main</text>
<g stroke="#94a3b8" stroke-width="2" fill="none">
<path d="M130 140 L170 68"/><path d="M130 140 L170 228"/>
<path d="M320 68 L370 38"/><path d="M320 68 L370 112"/><path d="M320 68 L370 186"/>
<path d="M520 38 L570 132"/><path d="M520 112 L570 140"/><path d="M320 228 L650 228 L650 168"/>
</g>
</g>
</svg>
:::

## Triggers and global settings

```yaml file=.github/workflows/ci.yml
on:
  push:
    branches: [main]
  pull_request:
  workflow_dispatch:
    inputs:
      register_model:
        description: Train and register a challenger model
        type: boolean
        default: true

permissions:
  contents: read

env:
  PYTHON_VERSION: "3.12"
  MLFLOW_DISABLE_TELEMETRY: "true"
  DO_NOT_TRACK: "true"
```

- Runs on every **push to main**, on every **pull request**, and manually via **workflow_dispatch**, which adds a "Run workflow" button in the Actions tab with a checkbox input, `register_model`.
- `permissions: contents: read` restricts the automatic `GITHUB_TOKEN` to reading the repository by default. Jobs that need more ask for it explicitly. **Least privilege** limits the damage if a step or a third-party action is compromised.
- `env:` at the top defines variables for every job.

## Job 1: test, on two Python versions

```yaml file=.github/workflows/ci.yml
test:
  runs-on: ubuntu-latest
  strategy:
    fail-fast: false
    matrix:
      python: ["3.12", "3.13"]
  name: test (python ${{ matrix.python }})
  steps:
    - uses: actions/checkout@v5
    - uses: actions/setup-python@v6
      with:
        python-version: ${{ matrix.python }}
        cache: pip
    - run: pip install -e ".[serving,training,producer,dev]"
    - run: ruff check src tests
    - run: ruff format --check src tests
    - run: mypy src
    - run: pytest -q --cov --cov-report=term --cov-fail-under=85
```

1. The **matrix** runs the whole job twice in parallel, once per Python version. `pyproject.toml` promises `requires-python = ">=3.12"`; the matrix is what keeps that promise honest. (It already caught one broken promise: the file used to say 3.11, but the pinned scikit-learn release needs 3.12, which only a 3.11 run revealed.) `fail-fast: false` lets every version finish, so you see whether a failure is specific to one.
2. `actions/checkout` clones the repository onto the runner. `@v5` pins the action's major version.
3. `actions/setup-python` installs the matrix's Python. `${{ ... }}` is an **expression**, evaluated by Actions before the step runs. `cache: pip` caches downloaded packages between runs, keyed on the dependency files.
4. Install the project in editable mode with all dependency groups.
5. **Lint** with ruff (Chapter 6), then check formatting: style problems and likely bugs fail the build.
6. **Type-check** with mypy: it reads the type hints and reports calls that cannot work, such as passing a list where an array is expected, without running anything.
7. **Test** with pytest: feature, sink, training, API, Kafka bridge, producer, promotion, MLflow registry and monitoring tests, including the offline-versus-online skew test from Chapter 14. `--cov` measures which lines the tests executed, and `--cov-fail-under=85` fails the job if coverage drops below 85%. Coverage is a floor, not a goal: it shows what is *not* tested, but a covered line is not necessarily a checked one.

## Job 1b: manifests

```yaml file=.github/workflows/ci.yml
- name: Kubernetes manifests (render and validate against the API schema)
  run: kubectl kustomize k8s | kubeconform -strict -summary -kubernetes-version 1.33.0 -
- name: Prometheus config, alert rules, rule unit tests and dashboard queries
  run: |
    promtool check config --syntax-only monitoring/prometheus/prometheus.yml
    promtool check rules monitoring/prometheus/alerts.yml
    (cd monitoring/prometheus && promtool test rules alerts.test.yml)
    python3 scripts/dashboard_queries.py > /tmp/dashboard-rules.yml
    promtool check rules /tmp/dashboard-rules.yml
- name: Compose file
  run: docker compose config -q
- name: Generated files are up to date (dashboard, field guide HTML, sales site)
  run: |
    pip install -q markdown==3.11.4 pygments==2.21.0
    python scripts/build_dashboard.py
    python docs/_src/build.py
    python site/_src/build.py
    git diff --exit-code --stat || { echo "Rebuild and commit the generated files listed above."; exit 1; }
```

- `kubectl kustomize k8s` renders the Kubernetes YAML. On its own that only proves the YAML parses. **kubeconform** checks every rendered object against the official Kubernetes API schema, so a misspelt field (`replica:` instead of `replicas:`) or a wrong type fails here rather than at deploy time. `-strict` rejects unknown fields.
- **promtool** ships with Prometheus. `check rules` validates the alert rules' PromQL; `test rules` runs unit tests that feed synthetic time series into the rules and assert which alerts fire and when (Chapter 22). The last two lines borrow the same checker for the Grafana dashboard: a small script turns every panel's query into a recording rule, so a PromQL typo in a panel fails CI instead of showing "No data" in production. The parentheses run the `cd` in a subshell, so the next command starts back in the repository root.
- `docker compose config -q` parses and validates the Compose file quietly. The `|` makes a multi-line YAML string, run as a shell script.
- The last step guards files that are generated from a source: the dashboard JSON, this guide's HTML and the sales site. It rebuilds them and `git diff --exit-code` fails if anything changed, which means someone edited a source and forgot to rebuild (or edited the output by hand). `make generate` does the rebuild locally. The library versions are pinned because a different syntax highlighter version would produce slightly different HTML.

If any step exits with a non-zero code, the job fails and the later jobs, which `need` it, do not run.

## Jobs 1c and 1d: smoke and spark

Unit tests run the code; they do not run the *container*. The `smoke` job does: `scripts/smoke_test.sh` trains a small model, builds the real serving image, starts it next to a Redis **service container** (`services: redis:` in the job, a sidecar GitHub Actions starts for you), waits for `/readyz`, scores and explains a transaction, checks that bad input gets a 422 and that `/metrics` counts the request. A missing system library in the Dockerfile, a wrong entry point or a broken import only in the slim image all fail here. Finally it installs k6 and replays 200 events per second for 20 seconds against the container with the same `p(95)<100` threshold as Chapter 19's load test. On a shared CI runner, without Kafka or Spark competing for CPU, the real p95 is a few milliseconds, so the gate does not flap; what it catches is a change that makes scoring an order of magnitude slower, such as computing SHAP values on every request.

The `spark` job installs Java (`actions/setup-java`) and pyspark, and runs the Spark-to-Redis parity test from Chapter 11. It is separate because pyspark is a 400 MB download the other jobs do not need. The image builds wait for all four checks: there is no point publishing an image whose container does not start.

## Job 2: images, a matrix of five builds

```yaml file=.github/workflows/ci.yml
images:
  needs: test
  runs-on: ubuntu-latest
  permissions:
    contents: read
    packages: write
  strategy:
    fail-fast: false
    matrix:
      include:
        - { name: fraud-serving, dockerfile: docker/python.Dockerfile, extras: serving }
        - { name: fraud-training, dockerfile: docker/python.Dockerfile, extras: training }
        - { name: fraud-producer, dockerfile: docker/python.Dockerfile, extras: producer }
        - { name: fraud-spark, dockerfile: docker/spark.Dockerfile, extras: "" }
        - { name: fraud-mlflow, dockerfile: docker/mlflow.Dockerfile, extras: "" }
  env:
    PUSH: ${{ github.event_name == 'push' && github.ref == 'refs/heads/main' }}
```

- `needs: test`: only build images if tests passed.
- `packages: write` lets this job push to **GitHub Container Registry (GHCR)**. Only this job gets that permission.
- A **matrix** runs the same steps once per entry, in parallel: five jobs, each with `matrix.name`, `matrix.dockerfile` and `matrix.extras` set. `fail-fast: false` lets the other builds finish even if one fails, so you see all problems at once.
- `PUSH` is `true` only for a push to `main`. Pull requests build images (proving the Dockerfiles work) but never publish them.

```yaml file=.github/workflows/ci.yml
- if: env.PUSH == 'true'
  uses: docker/login-action@v3
  with:
    registry: ghcr.io
    username: ${{ github.actor }}
    password: ${{ secrets.GITHUB_TOKEN }}
- uses: docker/build-push-action@v6
  with:
    context: .
    file: ${{ matrix.dockerfile }}
    build-args: ${{ matrix.extras && format('EXTRAS={0}', matrix.extras) || '' }}
    push: ${{ env.PUSH == 'true' }}
    tags: |
      ghcr.io/${{ github.repository }}/${{ matrix.name }}:${{ github.sha }}
      ghcr.io/${{ github.repository }}/${{ matrix.name }}:latest
    cache-from: type=gha,scope=${{ matrix.name }}
    cache-to: type=gha,mode=max,scope=${{ matrix.name }}
```

- `if:` makes a step conditional: log in to GHCR only when pushing. `secrets.GITHUB_TOKEN` is a short-lived token GitHub creates for every run; secrets are masked in logs.
- `matrix.extras && format('EXTRAS={0}', matrix.extras) || ''` is the expression language's version of a conditional: if `extras` is non-empty, produce `EXTRAS=serving`; otherwise an empty string (the Spark and MLflow Dockerfiles take no such argument).
- Each image gets two **tags**: the exact commit SHA (immutable, for deployments and rollbacks) and `latest` (convenient for humans).
- `cache-from` / `cache-to: type=gha` stores Docker layer cache in GitHub's cache service, one scope per image, so unchanged layers (Chapter 20) are not rebuilt on the next run. `mode=max` caches intermediate layers too.

## Job 3: register-model, continuous training with a gate

```yaml file=.github/workflows/ci.yml
register-model:
  needs: test
  if: github.event_name == 'push' || (github.event_name == 'workflow_dispatch' && inputs.register_model)
  runs-on: ubuntu-latest
  env:
    MLFLOW_TRACKING_URI: ${{ secrets.MLFLOW_TRACKING_URI || 'sqlite:///mlflow.db' }}
  steps:
    # checkout, setup-python, pip install -e ".[training]"
    - name: Train, evaluate and register challenger
      run: >
        python -m fraud.training.train --rows 500000 --profile deep
        --register --alias challenger --min-precision 0.3 --out artifacts
    - uses: actions/upload-artifact@v4
      with:
        name: model-${{ github.sha }}
        path: |
          artifacts/
          mlflow.db
          mlartifacts/
        if-no-files-found: ignore
```

- **Job-level `if`**: run on pushes to main, or when someone clicks "Run workflow" with the box ticked. Not on pull requests, since training costs minutes of compute.
- `MLFLOW_TRACKING_URI` uses a repository **secret** if one is configured, pointing at a shared MLflow server, and otherwise falls back to a local SQLite file. The same command works in both cases.
- `run: >` is YAML's **folded** string: the lines are joined with spaces into one command.
- `--min-precision 0.3` is the **quality gate**. If the challenger's test precision at 80% recall is below 0.3, `train.py` raises `SystemExit` with a message, the step fails, and the run is red. A broken feature, a bad data change or a bug that ruins the model cannot slip into the registry silently.
- `upload-artifact` saves the model files, metrics and the SQLite registry as a downloadable **build artifact** named after the commit, so every run's model can be inspected later even without a shared MLflow.

Watch a run unfold, and break things to see how failures propagate:

[[sim:ci]]

## Reading and debugging runs

On GitHub, the **Actions** tab lists runs; click one to see the job graph, then a job to see each step's log. Failed steps are expanded automatically. Useful habits:

- Reproduce locally first: the `test` job is just `ruff check src tests` and `pytest -q`, which you can run in seconds.
- A red check on a pull request blocks nothing by default; **branch protection rules** (Settings → Branches) can require checks to pass before merging. That is how teams make CI mandatory.
- **Re-run failed jobs** for flaky infrastructure issues, but never to make a genuinely failing test pass by luck.
- Pin third-party actions to a version (`@v5`), or for maximum security to a full commit SHA, since an action runs with your job's permissions.

## Try it on the platform

:::try Make CI work for you
1. In the repository on GitHub, open **Actions → CI** and look at the latest run on `main`: the job graph, the two Python versions, the five image builds, and the timing of each step.
2. Open **Packages** on the repository page to see the published images, then pull one: `docker pull ghcr.io/<owner>/real-time-fraud-detection/fraud-serving:latest` (private repositories need `docker login ghcr.io` with a personal access token).
3. Download the `model-<sha>` artifact from a run and open `artifacts/deep_metrics.json`: the same numbers MLflow would show.
4. Click **Run workflow** on the CI page to trigger a manual run with the checkbox ticked, and watch `register-model`.
5. On a branch, deliberately break a test (Chapter 6's experiment with `bucket_range`), push, open a pull request, and watch the `test` job fail and the other jobs never start. Then revert.
:::

## Summary

- CI integrates and tests every change automatically; CD makes every passing change releasable; continuous training retrains and gates models.
- Workflows are YAML: triggers, jobs on fresh runners, steps that run commands or use actions; `needs` orders jobs, matrices fan them out.
- Least-privilege `permissions`, masked `secrets`, conditional steps and expressions keep pipelines safe and flexible.
- Our pipeline: test on two Python versions and manifests (schema and alert-rule validation), then a container smoke test and a Spark parity test → images (five parallel builds with layer caching, pushed to GHCR only from main) and register-model (train, precision gate, register, upload artifacts).

## Watch

[[video:R8_veQiYBjI|GitHub Actions Tutorial: Basic Concepts and CI/CD Pipeline with Docker|TechWorld with Nana|English|30 min]]
[[video:apGV9Kg7ics|Complete Git and GitHub Tutorial|Kunal Kushwaha|English (Indian)|long]]

## Certification

[[cert:GitHub Actions certification (GH-200)|GitHub and Microsoft|https://learn.microsoft.com/credentials/certifications/github-actions|Covers authoring workflows, actions, runners, secrets, artifacts and enterprise management: everything in this chapter and more.]]
[[cert:GitHub certifications overview|GitHub|https://docs.github.com/en/get-started/showcase-your-expertise-with-github-certifications/about-github-certifications|GitHub Foundations is a gentler first step if you are new to GitHub itself.]]

## Exercises

:::exercise Which jobs run?
For each event, list which of `test` and `manifests` (and the `smoke` and `spark` jobs that follow `test`), `images` (and whether it pushes) and `register-model` run: (a) a pull request; (b) a push to `main`; (c) a manual run with `register_model` unticked; (d) a push to a feature branch without a pull request.
???
(a) test and manifests; images (build only, no push); register-model does not run. (b) test and manifests; images (build and push to GHCR); register-model. (c) test and manifests; images (build only, since the event is not a push); register-model does not run because the input is false. (d) Nothing: `push` is limited to `branches: [main]`.
:::

:::exercise Read an expression
What does `${{ secrets.MLFLOW_TRACKING_URI || 'sqlite:///mlflow.db' }}` evaluate to in a fork of the repository where the secret is not set? Why is this useful?
???
Secrets that are not set evaluate to an empty string, which is falsy, so the expression returns `sqlite:///mlflow.db`. The same workflow works out of the box for anyone (training against a local SQLite registry) and against a shared server once the secret is added, with no edits to the file.
:::

:::exercise Add a scheduled retrain
Add a trigger that runs the workflow every Monday at 03:00 UTC, and make sure `register-model` runs on it.
???
Add under `on:`:
```yaml
  schedule:
    - cron: "0 3 * * 1"
```
and extend the job condition: `if: github.event_name == 'push' || github.event_name == 'schedule' || (github.event_name == 'workflow_dispatch' && inputs.register_model)`.
:::

:::exercise The gate in Python
Find the code in `train.py` that implements `--min-precision`, and explain how a Python exception becomes a red CI job.
???
At the end of `main()`: `if result.precision_at_recall < args.min_precision: raise SystemExit(f"precision@... < required ...")`. `SystemExit` with a string argument prints the message to stderr and makes the Python process exit with status 1. GitHub Actions treats any non-zero exit status of a `run:` step as a failure, marks the step and job red, and stops the job.
:::

:::exercise Least privilege
Why does only the `images` job get `packages: write`? What could happen if the whole workflow had it?
???
Only that job needs to push images. If every job had write access to packages, a compromised dependency installed during `pip install` in the test job (or a malicious third-party action) could use the token to publish poisoned images under the project's name. Granting the permission to one job limits the blast radius.
:::
