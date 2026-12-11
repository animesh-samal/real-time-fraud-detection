---
title: Docker and Docker Compose
part: 5
subtitle: Shipping software in containers, and starting eleven services with one command
minutes: 60
learn: explain what a container is (and is not), and the Linux features behind it; read Dockerfiles line by line and reason about layers and the build cache; understand images, tags, registries, volumes, networks and port mapping; read docker-compose.yml including YAML anchors, healthchecks, depends_on conditions, tmpfs and profiles; use the everyday Docker commands with confidence
---

## "It works on my machine"

Before containers, deploying software meant writing long installation guides: install Python 3.12, but not 3.13; install `libgomp1`; set these environment variables; make sure no other program uses port 5000. Every server drifted slightly from the guide, and every new developer lost a day setting up. "It works on my machine" was a running joke because it was a daily reality.

Shipping had the same problem before 1956, when every cargo item (barrels, sacks, crates) was loaded by hand in a different way. The **shipping container** standardised the box: whatever is inside, every crane, ship and truck in the world handles it identically. In 2013, a company called dotCloud open-sourced its internal tool, **Docker**, which did the same for software: package an application with *everything* it needs into a standard image, and run it identically on any Linux machine.

## What a container really is

A container is **not** a virtual machine. A VM emulates a whole computer and runs a complete operating system with its own kernel. A container is just an ordinary Linux process that the kernel has been told to isolate, using features that existed before Docker:

- **Namespaces** give the process its own view of the system: its own process list (it is PID 1 in its world), its own network interfaces and ports, its own filesystem root, its own hostname.
- **Control groups (cgroups)** limit how much CPU and memory it may use.
- A **layered filesystem** (overlayfs) gives it a filesystem assembled from read-only image layers plus a thin writable layer on top.

:::figure Virtual machines carry a whole operating system each; containers share the host's kernel
<svg viewBox="0 0 720 240" width="720">
<g font-family="Inter, sans-serif" font-size="12" text-anchor="middle" font-weight="700">
<text x="180" y="20" fill="#334155">Virtual machines</text><text x="540" y="20" fill="#334155">Containers</text>
<rect x="20" y="200" width="320" height="30" rx="8" fill="#334155"/><text x="180" y="220" fill="#fff">hardware + host OS</text>
<rect x="20" y="164" width="320" height="30" rx="8" fill="#64748b"/><text x="180" y="184" fill="#fff">hypervisor</text>
<g fill="#cbd5e1"><rect x="20" y="96" width="100" height="62" rx="8"/><rect x="130" y="96" width="100" height="62" rx="8"/><rect x="240" y="96" width="100" height="62" rx="8"/></g>
<g fill="#334155" font-weight="400"><text x="70" y="122">guest OS</text><text x="70" y="140">+ kernel</text><text x="180" y="122">guest OS</text><text x="180" y="140">+ kernel</text><text x="290" y="122">guest OS</text><text x="290" y="140">+ kernel</text></g>
<g fill="#0284c7"><rect x="20" y="40" width="100" height="50" rx="8"/><rect x="130" y="40" width="100" height="50" rx="8"/><rect x="240" y="40" width="100" height="50" rx="8"/></g>
<g fill="#fff"><text x="70" y="70">app A</text><text x="180" y="70">app B</text><text x="290" y="70">app C</text></g>
<rect x="380" y="200" width="320" height="30" rx="8" fill="#334155"/><text x="540" y="220" fill="#fff">hardware + host OS (one Linux kernel)</text>
<rect x="380" y="164" width="320" height="30" rx="8" fill="#64748b"/><text x="540" y="184" fill="#fff">container runtime (Docker)</text>
<g fill="#0284c7"><rect x="380" y="96" width="100" height="62" rx="8"/><rect x="490" y="96" width="100" height="62" rx="8"/><rect x="600" y="96" width="100" height="62" rx="8"/></g>
<g fill="#fff"><text x="430" y="122">app A</text><text x="540" y="122">app B</text><text x="650" y="122">app C</text></g>
<g fill="#e0f2fe" font-weight="400"><text x="430" y="140">+ its libraries</text><text x="540" y="140">+ its libraries</text><text x="650" y="140">+ its libraries</text></g>
</g>
</svg>
:::

That is why containers start in milliseconds and dozens run on a laptop: there is no OS to boot. The trade-off is weaker isolation than a VM (they share the kernel), and Linux containers need a Linux kernel. On macOS and Windows, Docker Desktop quietly runs a small Linux VM to host them.

## Images, layers and the build cache

An **image** is a read-only template: a stack of filesystem **layers** plus metadata (default command, environment, user). A **container** is a running instance of an image, with a writable layer on top that disappears when the container is removed.

You build an image from a **Dockerfile**: a recipe in which most instructions add one layer. Here is our main one, used for the scoring API, the bridge, the producer and the trainer:

```dockerfile file=docker/python.Dockerfile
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
```

| Line | What it does |
|---|---|
| `FROM python:3.12-slim` | start from the official Python image, "slim" variant (Debian with only essentials, about 50 MB compressed). `AS base` names the stage |
| `ARG EXTRAS=serving` | a build-time variable; Compose passes `serving`, `training` or `producer` |
| `ENV ...` | environment variables baked into the image. `PYTHONUNBUFFERED=1` makes `print` and logs appear immediately in `docker logs`; `PYTHONDONTWRITEBYTECODE=1` skips `.pyc` files; `PIP_NO_CACHE_DIR=1` keeps pip's download cache out of the image; the rest switch off telemetry |
| `RUN apt-get ... libgomp1 ...` | install the OpenMP runtime LightGBM needs, then delete apt's package lists **in the same RUN** so they never land in a layer |
| `WORKDIR /app` | create and move into `/app` |
| `COPY ...` | copy project metadata and source code from the build context into the image |
| `RUN pip install ".[${EXTRAS}]"` | install the package with one optional dependency group from `pyproject.toml` (Chapter 6) |
| `RUN useradd ... USER app` | create an unprivileged user and switch to it; containers should not run as root |

**The build cache.** Docker caches every layer. When rebuilding, it reuses a cached layer if the instruction and its inputs are unchanged, and **rebuilds everything after the first change**. Instruction order therefore matters enormously: put rarely changing things (OS packages, dependencies) first and frequently changing things (your source code) last.

Look closely at our Dockerfile: `COPY src` comes *before* `pip install`. Changing one line of Python therefore invalidates the install layer, and every rebuild reinstalls LightGBM, pandas and FastAPI. That is simple and correct, but slow to iterate; one of this chapter's exercises fixes it. Try the effect in the simulation:

[[sim:layers]]

:::python What `.[serving]` means
`pip install ".[serving]"` installs the project in the current directory (`.`) plus the optional dependency group `serving`, defined in `pyproject.toml` under `[project.optional-dependencies]`. The quotes stop the shell from interpreting the square brackets. One Dockerfile, three dependency sets: the trainer image does not carry FastAPI, and the serving image does not carry training-only libraries.
:::

### The other two Dockerfiles

`mlflow.Dockerfile` is the simplest possible service image: slim Python, `pip install mlflow==3.18.1` (an **exact version pin**, so rebuilds are reproducible), a non-root user, `EXPOSE 5000` (documentation of the port; it does not publish anything by itself) and a `CMD`.

`spark.Dockerfile` starts from the official `apache/spark:4.0.1-python3` image, bakes the Kafka connector jars in at build time (Chapter 11), installs the three Python libraries the job needs, copies the source and sets `PYTHONPATH` so `import fraud` works without installing the package. Its `CMD` is the `spark-submit` command line.

`CMD` versus `ENTRYPOINT`: `CMD` is the default command, easily replaced (`docker compose run trainer python -m fraud.training.promote` replaces it). `ENTRYPOINT` is a fixed prefix; arguments are appended to it. Using the **exec form** (a JSON list) rather than a shell string means the program runs as PID 1 and receives stop signals directly, so it can shut down cleanly.

### What gets sent to the build

`docker build` first sends the **build context** (the directory, here the repository root) to the builder. `.dockerignore` excludes paths, like `.gitignore` for builds. Ours excludes `.git`, `data`, `mlruns`, `k8s`, `monitoring` and caches: faster builds, smaller context, and no risk of copying a large dataset or secrets into an image.

## Registries and tags

Images are stored in **registries**: Docker Hub (where `python`, `redis` and `grafana/grafana` come from), GitHub Container Registry (`ghcr.io`, where our CI pushes, Chapter 23), and the cloud providers' registries. An image name like `redis:7.4-alpine` is `repository:tag`. **Tags are movable labels**, like git branches: `redis:7.4-alpine` today may be a slightly newer build next month. For full reproducibility, pin by **digest** (`redis@sha256:...`), which identifies exact content. This project pins specific versions (`redis:7.4-alpine`, `prom/prometheus:v3.5.0`, `grafana/grafana:12.1.0`) and never pulls a `latest` tag.

## Docker Compose: the whole platform in one file

Running eleven containers with the right networks, ports, volumes and start order by hand would be miserable. **Docker Compose** describes them all in `docker-compose.yml` and manages them together: `docker compose up -d` starts everything, `docker compose down` stops and removes it.

### Networking for free

Compose creates a private network for the project. Every service is reachable from the others **by its service name**: the API connects to `redis://redis:6379`, the bridge to `http://scoring:8000/score`, everyone to `redpanda:9092`. Docker runs an internal DNS server that resolves these names. **`ports: ["8000:8000"]`** additionally publishes a container port on your machine (`host:container`) so you can reach it at `localhost:8000`. Services without `ports` are reachable only inside the network.

### YAML anchors: don't repeat yourself

```yaml file=docker-compose.yml
x-python: &python
  restart: unless-stopped
  environment: &python-env
    KAFKA_BOOTSTRAP: redpanda:9092
    REDIS_URL: redis://redis:6379/0
    MLFLOW_TRACKING_URI: http://mlflow:5000
    MODEL_NAME: fraud-lgbm
```

Top-level keys starting with `x-` are ignored by Compose, so they can hold reusable fragments. `&python` names this block as an **anchor**; `&python-env` anchors the inner environment map. Services then reuse them:

```yaml file=docker-compose.yml
scoring:
  <<: *python
  environment:
    <<: *python-env
    MODEL_REFRESH_SECONDS: "15"
    PROMETHEUS_MULTIPROC_DIR: /tmp/prometheus
```

`*python` is an **alias** that refers to the anchored block, and `<<:` **merges** its keys into the current map. So `scoring` gets `restart: unless-stopped` and the four shared variables, plus its own two. This is plain YAML, not a Compose feature.

### Start order that actually waits

```yaml file=docker-compose.yml
depends_on:
  redis: { condition: service_healthy }
  trainer: { condition: service_completed_successfully }
```

Plain `depends_on` only waits for a container to *start*, not to be *ready*. Conditions fix that:

- `service_healthy` waits until the dependency's **healthcheck** passes. Redis's healthcheck runs `redis-cli ping` every 5 seconds; MLflow's and the scoring API's run a tiny Python HTTP request against `/health` and `/readyz`; Redpanda's runs `rpk cluster health`.
- `service_completed_successfully` waits until a one-off container exits with code 0. The `topics` container creates the Kafka topics and exits; the `trainer` trains and registers the two models and exits.

The result is a dependency chain: Redpanda healthy → topics created → Spark starts; MLflow healthy → trainer finishes → scoring ready → bridge → producer. One command brings the whole platform up in the right order.

### Volumes and tmpfs

Container filesystems are disposable. Data that must outlive a container goes in a **volume**: `mlflow-data` holds the registry and model files; `spark-checkpoints` holds Spark's offsets and state, so the job resumes after a restart (Chapter 11). **Bind mounts** map a host folder into a container instead: Prometheus and Grafana read their configuration from `./monitoring/...` with `:ro` (read-only).

```yaml file=docker-compose.yml
tmpfs: ["/tmp/prometheus:mode=1777"]  # multiprocess metrics need an empty directory per start
```

A **tmpfs** mount is a folder in memory, empty on every start. The API's two uvicorn workers write metric files there (Chapter 22) and stale files from a previous run would corrupt the totals. `mode=1777` lets any user write, with the sticky bit.

### Profiles and restart policies

`profiles: ["loadtest"]` on the `k6` service means it does not start with a plain `up`; you run it on demand with `--profile loadtest`. `restart: unless-stopped` makes Docker restart a crashed service automatically, unless you stopped it yourself.

## The commands you will actually use

| Command | Does |
|---|---|
| `docker compose up -d` | build if needed and start everything in the background |
| `docker compose ps` | list services, state and health |
| `docker compose logs -f scoring` | follow one service's logs |
| `docker compose exec redis redis-cli` | run a command inside a running container |
| `docker compose run --rm trainer python -m fraud.training.promote` | start a one-off container with a different command, removed after |
| `docker compose restart spark-features` | restart one service |
| `docker compose build scoring` | rebuild one image |
| `docker compose down` | stop and remove containers (volumes survive) |
| `docker compose down -v` | ...and delete volumes too: a full reset |
| `docker stats` | live CPU and memory per container |
| `docker system df` / `docker system prune` | see and reclaim disk space |

## Try it on the platform

:::try Explore the containers
1. `docker compose ps`: which services are healthy, and which have exited (and should have)?
2. `docker compose exec scoring sh`, then inside: `whoami` (you are `app`, not root), `ps aux` (uvicorn is near PID 1), `env | grep REDIS`, `cat /etc/os-release`. Type `exit`.
3. `docker image history fraud-serving:dev`: every layer and its size. Which layer is the largest?
4. Prove the cache: `docker compose build scoring` twice. The second build finishes in seconds. Now add a comment to `src/fraud/serving/app.py` and build again: watch which steps rerun.
5. `docker stats` during a load test (Chapter 19): which container uses the most CPU?
:::

## Summary

- Containers are isolated Linux processes (namespaces, cgroups, layered filesystems), not VMs: fast, light, shared kernel.
- Images are stacks of cached layers built from a Dockerfile; order instructions from least to most frequently changing.
- Our images use slim bases, exact version pins, cleanup in the same layer, optional dependency groups and non-root users.
- Tags move, digests do not; registries store images.
- Compose runs the platform: service-name DNS, published ports, YAML anchors, healthchecks with `depends_on` conditions, volumes, tmpfs and profiles.

## Watch

[[video:Gjnup-PuquQ|Docker in 100 Seconds|Fireship|English|2 min]]
[[video:pg19Z8LL06w|Docker Crash Course for Absolute Beginners|TechWorld with Nana|English|1 hour]]
[[video:SXwC9fSwct8|Ultimate Docker Compose Tutorial|TechWorld with Nana|English|1 hour]]
[[video:GFgJkfScVNU|Learn Docker in 1 Hour|JavaScript Mastery|English|1 hour]]
[[video:veLvL3wPZrI|Docker Full Course in Hindi|PK Nara RPN Services|Hindi|long]]

## Certification

[[cert:Docker Certified Associate (DCA)|Mirantis|https://training.mirantis.com/certification/dca-certification-exam/|The established Docker certification: images, Dockerfiles, networking, storage, security and orchestration.]]

## Exercises

:::exercise Fix the cache
Rewrite `python.Dockerfile` so that changing a Python source file does not reinstall all dependencies.
???
Install dependencies from `pyproject.toml` before copying the source, then install the package itself without dependencies:
```dockerfile
WORKDIR /app
COPY pyproject.toml README.md ./
RUN mkdir -p src/fraud && touch src/fraud/__init__.py && pip install ".[${EXTRAS}]"
COPY src ./src
RUN pip install --no-deps --force-reinstall .
```
The first `pip install` (with an empty placeholder package) pulls every dependency into a layer that only changes when `pyproject.toml` changes. After `COPY src`, `pip install --no-deps --force-reinstall .` replaces the placeholder with our real code in a second or two. An alternative is to export a requirements file and `pip install -r` it before copying the source.
:::

:::exercise Ports
Inside the Compose network the API is `scoring:8000`. From your laptop it is `localhost:8000`. What would you change so that it is reachable from your laptop at `localhost:9000` instead, and would the bridge need any change?
???
Change the mapping to `ports: ["9000:8000"]` (host port 9000 to container port 8000). The bridge needs no change: it talks to `scoring:8000` inside the network, which does not involve published ports.
:::

:::exercise Why the healthcheck?
What could go wrong if the `scoring` service used plain `depends_on: [trainer, redis]` without conditions?
???
Without conditions, Compose only waits for the trainer and Redis containers to *start*. The API would start while the trainer is still training (no champion in the registry, so `/score` returns 503) and possibly before Redis accepts connections. The bridge, started next, would then send a flood of requests that all fail. Conditions make the platform start in a working state.
:::

:::exercise Container or VM?
For each, would you pick a container or a VM, and why? (a) running the scoring API; (b) running Windows software on a Linux server; (c) letting untrusted customers run arbitrary code on your servers.
???
(a) Container: lightweight, fast to start, ideal for a stateless service. (b) VM: containers share the host kernel, so Windows software needs a Windows kernel, which means a VM. (c) A VM, or a hardened sandbox such as gVisor or Firecracker microVMs: shared-kernel containers are a weaker security boundary for hostile code.
:::

:::exercise Read the anchor
After YAML merging, list the environment variables the `bridge` service receives.
???
From `*python-env`: `KAFKA_BOOTSTRAP=redpanda:9092`, `REDIS_URL=redis://redis:6379/0`, `MLFLOW_TRACKING_URI=http://mlflow:5000`, `MODEL_NAME=fraud-lgbm`; plus its own `SCORING_URL=http://scoring:8000/score`. It also gets `restart: unless-stopped` from `*python`.
:::
