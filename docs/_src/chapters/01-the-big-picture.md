---
title: The Big Picture
part: 0
subtitle: Fifty milliseconds in the life of a card payment
minutes: 35
learn: follow one transaction through every component of the platform; learn why each technology exists, in one sentence each; set up your own lab and run the whole platform on your laptop; understand how this book is organised and how to use it
---

## A story to begin with

It is 2:14 in the morning. Somewhere, a stranger has just logged into Priya's bank account with a password stolen from a forum. In the next four minutes they will move her savings, ₹3,80,000, to an account they control, in three quick transfers. Then a second account, a "mule", will withdraw the money as cash.

Priya is asleep. Her bank's fraud team is asleep. The only thing awake is software.

That software has to answer one question, again and again, thousands of times a second: **does this payment look like fraud?** And it has to answer *before the money moves*, which in practice means in well under a tenth of a second.

This book is about building that software. Not a toy version: the repository you are reading this book in contains a complete, working fraud detection platform. It streams card transactions through Apache Kafka, computes behaviour features with Apache Spark, keeps them in Redis, scores each payment with a LightGBM model served by FastAPI, tests a new model silently in "shadow mode", tracks everything in MLflow, packages it all in Docker containers, runs it on Kubernetes, watches it with Prometheus and Grafana, and tests and ships it with GitHub Actions.

If that sentence was full of words you do not know yet, good. By the end of this book you will know every one of them well enough to rebuild the platform yourself, explain it in an interview, and extend it.

:::key
Fraud detection is a race. A thief moves fast, so the system must decide in milliseconds, using what it knows about each account's *recent* behaviour. Every technology in this platform exists to make that decision fast, correct, safe to change, and easy to watch.
:::

## The platform on one page

Here is the whole system. Do not try to memorise it. You will meet each box in its own chapter, and by the end this picture will feel obvious.

[[flow:Producer/replays payments|Kafka/the event log|Spark/computes features|Redis/feature memory|FastAPI/scores in ms]]

And the supporting cast, which makes the main line trustworthy:

[[flow:MLflow/model registry|Docker/packaging|Kubernetes/runs it all|Prometheus/collects metrics|Grafana/dashboards]]

Let us walk one payment through the main line, slowly.

### Step 1. A payment happens: the producer

In a real bank, a card terminal or a mobile app creates a payment event. We do not have a bank, so we use **PaySim**, a well-known synthetic dataset that imitates mobile money transactions, including realistic fraud. Our `producer` program reads those transactions and replays them, a few hundred per second, as if they were happening right now.

Each payment is a small JSON document. JSON is just text that describes data with keys and values:

```json
{
  "tx_id": "tx000004521-0",
  "ts": 1765459200.0,
  "type": "TRANSFER",
  "amount": 181000.0,
  "name_orig": "C1231006815",
  "old_balance_orig": 181000.0,
  "new_balance_orig": 0.0,
  "name_dest": "C1666544295",
  "old_balance_dest": 0.0,
  "new_balance_dest": 0.0
}
```

Read it like a sentence: *at time `ts`, customer `C1231006815` transferred 181,000 to customer `C1666544295`, which emptied their account.* That last part, the balance going to zero, is suspicious. Keep it in mind.

### Step 2. The event is written to a log: Kafka

The producer does not send the payment to the fraud model directly. It writes it to **Apache Kafka** (we run a Kafka-compatible engine called **Redpanda**). Kafka is an append-only log: a very long, very fast, very durable list of events. Anyone who is interested can read from it, at their own pace, without slowing anyone else down.

Why not just call the model directly? Because two very different jobs want to read every payment: one job computes behaviour statistics, and another job scores fraud. Kafka lets both read the same events independently. If one of them crashes, the events wait patiently in the log until it comes back. Chapter 10 is all about this.

### Step 3. Behaviour is summarised: Spark Structured Streaming

A single payment says little on its own. A transfer of 181,000 might be normal for a business and wildly abnormal for a student. What matters is **behaviour over time**: How many payments did this account make in the last hour? How much money did it move in the last 24 hours? Has the receiving account suddenly received five transfers from strangers?

**Apache Spark** is a distributed data processing engine. Its **Structured Streaming** mode reads the Kafka log continuously and keeps running totals per account: counts and sums of money in one-minute buckets and one-hour buckets. Chapter 11 explains how.

### Step 4. The summaries are stored in fast memory: Redis

Spark writes those running totals into **Redis**, an in-memory database that answers simple questions in well under a millisecond. Redis is the platform's short-term memory: "what has account C123 been doing lately?" Chapter 12.

### Step 5. The payment is scored: FastAPI and LightGBM

A small bridge program reads each payment from Kafka and sends it, over HTTP, to the **scoring service**: a web API built with **FastAPI**. For each payment, the service:

1. checks the JSON is valid,
2. fetches the account's recent buckets from Redis in a single round trip,
3. turns them into 21 numbers called **features** (for example "number of payments by the sender in the last hour"),
4. feeds those numbers into a **LightGBM** model, a machine learning model made of hundreds of small decision trees, which returns a fraud score between 0 and 1,
5. compares the score with a threshold and answers `is_fraud: true` or `false`.

All of that takes about 5 to 50 milliseconds. Chapters 13 to 17 cover the machine learning and the service.

### Step 6. A second model watches quietly: shadow deployment

How do you know a new model is better before you trust it with real money? You let it **shadow** the current one. Our service loads two models: the **champion**, which makes the real decision, and the **challenger**, which scores the same payment *after* the answer has been sent, so it cannot slow anything down. We count how often they disagree. Chapter 18.

### Step 7. Everything is measured: Prometheus and Grafana

Every component exposes numbers: requests per second, latency, fraud rate, disagreement rate. **Prometheus** collects them every five seconds. **Grafana** draws them as live dashboards. Chapter 22.

### Step 8. Models are versioned: MLflow

Models are trained offline, on historical data, by a training script. Every training run, its settings, its scores and the model file itself are recorded in **MLflow**. MLflow's model registry holds versions of the model and two labels, `champion` and `challenger`. Moving a label is how we deploy. Chapter 16.

### Step 9. It all ships in boxes: Docker, Kubernetes, GitHub Actions

Each program runs in a **Docker** container, a sealed box with exactly the software it needs (Chapter 20). **Kubernetes** runs those boxes, restarts them when they crash and adds more when load rises (Chapter 21). **GitHub Actions** tests every change, builds the boxes and trains a candidate model automatically (Chapter 23).

## Watch it move

The simulation below is a miniature of the real platform. Each dot is a payment. Watch it travel through Kafka and Spark into Redis, and get scored by the API. Red dots are payments the model flags. Click **Inject a fraud burst** to replay Priya's night: four fast transfers out of one account.

[[sim:pipeline]]

Notice two things. First, the feature path (Kafka to Spark to Redis) and the scoring path (Kafka to API) run *in parallel*. Second, the very first transfer in the burst is often *not* flagged, because the account has no suspicious history yet, while the later ones are. That is velocity features at work, and it is exactly what happens on the real platform.

## Why so many technologies?

A fair question from any newcomer: "Couldn't one Python script do all of this?" For a hundred payments a day, yes. The platform is built for a harder world, and each technology solves one specific problem that appears as you grow.

| Problem | What goes wrong without a solution | Technology |
|---|---|---|
| Many programs need the same events, at different speeds | Programs block each other; a crash loses data | Kafka (Redpanda) |
| Behaviour must be summarised continuously, for millions of accounts | One machine cannot keep up; restarts lose totals | Spark Structured Streaming |
| Scoring must read history in under a millisecond | Database queries take 10 to 100 ms | Redis |
| A model must be accurate on rare fraud (1 in 668 payments) | Simple models miss most fraud or flag everyone | LightGBM |
| Models change; you must know which one is live and roll back | "Which model is in production?" has no answer | MLflow |
| The scoring API must be fast and validate inputs | Bad inputs crash the service; slow code misses deadlines | FastAPI |
| New models are risky | A bad model blocks real customers | Shadow deployment |
| "It works on my laptop" | Different versions everywhere | Docker |
| Machines crash, load changes | Manual restarts at 3 a.m. | Kubernetes |
| You cannot fix what you cannot see | Silent failures | Prometheus and Grafana |
| Humans make mistakes | Broken code reaches production | GitHub Actions |

:::analogy A restaurant kitchen
Think of the platform as a busy restaurant. Orders (payments) arrive at a ticket rail (Kafka). One cook keeps a running tally of what each table has ordered tonight (Spark), written on a whiteboard everyone can glance at (Redis). The head chef (the API) looks at each new order and the whiteboard and decides in seconds whether something is off. A trainee chef (the challenger) makes the same call silently, so the owner can see whether the trainee is ready. A recipe book with version numbers (MLflow) records how each dish is made. The kitchen manager (Kubernetes) replaces a cook who goes home sick, and the wall of screens (Grafana) shows how many orders are waiting.
:::

## Set up your lab

This book is meant to be read with the platform running next to it. Let us get it running now. You need about 8 GB of free memory and 15 GB of disk.

### 1. Install the tools

| Tool | What it is | How to install |
|---|---|---|
| Git | Version control, to download the code | [git-scm.com/downloads](https://git-scm.com/downloads) |
| Docker Desktop (or Docker Engine on Linux) | Runs containers | [docs.docker.com/get-docker](https://docs.docker.com/get-docker/) |
| Python 3.11 or newer | To run scripts and tests outside containers | [python.org/downloads](https://www.python.org/downloads/) |
| A code editor | To read the code | [VS Code](https://code.visualstudio.com/) is a good free choice |

On Windows, install Docker Desktop with the **WSL 2** backend and run every command in this book inside a WSL Ubuntu terminal. Chapter 2 explains what a terminal is if you have never used one.

:::note
Check each install from a terminal. Each command should print a version number, not an error:

```bash
git --version
docker --version
docker compose version
python3 --version
```
:::

### 2. Download the platform

```bash
git clone https://github.com/animesh-samal/real-time-fraud-detection.git
cd real-time-fraud-detection
```

### 3. Start everything

```bash
docker compose up -d --build
```

The first start takes a while (10 to 20 minutes on a laptop): Docker downloads base images, installs Python packages, and the trainer trains two models on one million synthetic transactions. You can watch progress with:

```bash
docker compose ps            # what is running
docker compose logs -f trainer   # follow the training (Ctrl+C to stop following)
```

When the trainer has finished and `scoring` shows as healthy, open these in your browser:

| What | URL | What you will see |
|---|---|---|
| Scoring API docs | [localhost:8000/docs](http://localhost:8000/docs) | Interactive API documentation; you can send a payment from the browser |
| Grafana | [localhost:3000](http://localhost:3000) | The live fraud dashboard |
| MLflow | [localhost:5000](http://localhost:5000) | Training runs and registered models |
| Prometheus | [localhost:9090](http://localhost:9090) | The raw metrics database |
| Spark UI | [localhost:4040](http://localhost:4040) | The streaming job's progress |

:::try Score your first payment
Send Priya's suspicious transfer to the API yourself:

```bash
curl -s localhost:8000/score -H 'content-type: application/json' -d '{
  "tx_id": "t1", "ts": '"$(date +%s)"', "type": "TRANSFER", "amount": 181.0,
  "name_orig": "C1", "old_balance_orig": 181.0, "new_balance_orig": 0.0,
  "name_dest": "C2", "old_balance_dest": 0.0, "new_balance_dest": 0.0}'
```

You get back something like `{"tx_id":"t1","score":0.93,"is_fraud":true,"threshold":0.41,"model_version":"1"}` (your exact numbers will differ, because they depend on the trained model). Now change `"type"` to `"PAYMENT"` and `new_balance_orig` to `100.0`, send it again, and watch the score fall. You have just used a machine learning system.
:::

When you are done for the day, stop everything with `docker compose down`. Add `-v` (`docker compose down -v`) to also delete the stored models and start completely fresh next time.

:::warn If something fails
The most common problems are not enough memory for Docker (raise it in Docker Desktop settings to at least 8 GB) and a port already used by another program (for example something else on port 5000; on macOS the AirPlay receiver uses it, and you can turn it off in System Settings). `docker compose logs <service>` shows what went wrong for one service.
:::

## The measured results

The README reports numbers measured on a single 4-CPU machine running the whole stack. You will learn exactly what each one means along the way, so treat this table as a promise of what is coming:

| Metric | Value | You will understand it in |
|---|---|---|
| Precision at 80% recall | 0.77 | Chapter 13 |
| PR-AUC | 0.87 | Chapter 13 |
| Class imbalance | 1 fraud per 668 payments | Chapter 13 |
| p95 latency at 500 events/s | 48 ms | Chapter 19 |
| p95 latency at 800 events/s | 186 ms (over the 100 ms target) | Chapter 19 |

## How this book works

The chapters build on each other in five parts:

1. **Foundations.** Linux, networking, Git, Python, data structures and algorithms, NumPy and pandas. If you are confident in an area, skim its summary and exercises and move on.
2. **Data in motion.** Streaming concepts, Kafka, Spark Structured Streaming, Redis.
3. **Machine learning.** ML foundations, features and leakage, decision trees and LightGBM, MLflow and MLOps.
4. **Serving models.** FastAPI, shadow deployment, performance and load testing.
5. **Shipping and operating.** Docker, Kubernetes, Prometheus and Grafana, GitHub Actions.

Then a final chapter on where to go next, and appendices with a glossary and command cheat sheet.

Inside chapters you will see these boxes:

:::try
Commands to run on your platform right now. This is where the learning sticks.
:::

:::python
A Python feature used in the code you just read, explained from scratch.
:::

:::analogy
An everyday comparison for an abstract idea.
:::

:::deep
Extra detail for the curious. Safe to skip on a first read.
:::

Every chapter ends with hand-picked videos (each one checked to exist, in English and sometimes Hindi), a certification that matches the skill, and optional exercises with answers hidden behind a click. Try the exercise before opening the answer: the struggle is where learning happens.

## Summary

- The platform decides, in milliseconds, whether a card payment is fraud, using each account's recent behaviour.
- Payments flow through Kafka. Spark turns them into per-account running totals in Redis. FastAPI reads those totals, builds features and scores with LightGBM.
- A challenger model scores silently next to the champion. MLflow versions models. Prometheus and Grafana watch everything. Docker, Kubernetes and GitHub Actions package, run and ship it.
- Each technology solves a specific problem that appears at scale. Learning *the problem* first makes the tool easy to understand.

## Watch

[[video:uvb00oaa3k8|Kafka in 100 Seconds|Fireship|English|2 min]]
[[video:G1rOthIU-uo|Redis in 100 Seconds|Fireship|English|2 min]]
[[video:Gjnup-PuquQ|Docker in 100 Seconds|Fireship|English|2 min]]
[[video:PziYflu8cB8|Kubernetes Explained in 100 Seconds|Fireship|English|2 min]]

Four very short videos. Watch all four now: they give your brain a hook for every chapter that follows.

## Exercises

:::exercise The two paths
Why does the platform read each payment from Kafka twice, once in Spark and once in the scoring bridge, instead of having Spark call the model after updating Redis?
???
Because the two jobs have different needs. Spark processes events in small batches every few seconds and cares about correct totals; the scorer must answer each event within milliseconds. Keeping them independent means a slow or restarting Spark job never delays scoring, and the scorer never blocks Spark. Kafka makes this cheap because any number of readers can read the same log independently. The cost is that the scorer may see features that are a few seconds stale, which the feature design tolerates on purpose (Chapter 14).
:::

:::exercise Read the JSON
In the example payment, which two fields together tell you the sender's account was emptied? Which field would you compare across many payments to detect "many transfers in a short time"?
???
`old_balance_orig` (181000.0) and `new_balance_orig` (0.0): the balance went to zero, and `amount` equals the old balance. To detect bursts you compare `ts` (the event time) across payments from the same `name_orig`.
:::

:::exercise Map the restaurant
In the restaurant analogy, which component is the whiteboard, and why must it be a whiteboard rather than the restaurant's accounting ledger?
???
Redis is the whiteboard. It must be quick to glance at (sub-millisecond reads) and only needs recent information; old totals can be wiped (Redis entries expire). An accounting ledger (a traditional database) is durable and complete but slower to read, which would blow the millisecond budget.
:::

:::exercise Lab check
After `docker compose up -d --build`, run `docker compose ps`. Which service is expected to show as exited, and why is that fine?
???
`trainer` and `topics` exit after doing their one job: `topics` creates the Kafka topics, `trainer` trains and registers the champion and challenger models. Other services wait for them to finish successfully (`service_completed_successfully` in `docker-compose.yml`). An exit code of 0 means success.
:::
