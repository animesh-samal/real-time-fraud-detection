---
title: Glossary
part: 6
subtitle: Every term in this book, in one or two plain sentences
minutes: 20
learn: look up any term quickly; find the chapter that explains it in depth
---

## How to use this glossary

Terms are in alphabetical order. The number in brackets is the chapter where the term is explained properly.

## A to C

| Term | Meaning |
|---|---|
| **Accuracy** | Fraction of predictions that are correct. Useless on imbalanced data, where "always say no" scores 99.85%. (13) |
| **Action (Spark)** | An operation such as `count`, `show` or `write` that makes Spark actually compute. (11) |
| **Alias (MLflow)** | A movable name such as `champion` that points at one model version. (16) |
| **Append / update / complete mode** | Structured Streaming output modes: only final rows, only changed rows, or the whole result each batch. (11) |
| **ASGI** | The interface between async Python web servers (uvicorn) and apps (FastAPI). (17) |
| **async / await** | Python syntax for coroutines that pause while waiting on I/O so others can run. (6) |
| **At-least-once** | Delivery guarantee where nothing is lost but something may be processed twice; needs idempotent writes. (9, 12) |
| **Bagging** | Training many models independently on random samples and averaging them, as random forests do. (15) |
| **Binary search** | Finding a value in sorted data by halving the range each step: O(log n). (7) |
| **Boosting** | Training models in sequence, each correcting the errors of the previous ones. (15) |
| **Broker** | A Kafka server that stores partitions and serves producers and consumers. (10) |
| **Bucket** | A fixed time slot (1 minute or 1 hour here) holding a count and a sum for one account. (9, 12) |
| **Build cache (Docker)** | Reuse of unchanged image layers on rebuild; everything after the first change rebuilds. (20) |
| **Cardinality** | The number of distinct values; in Prometheus, the number of time series a metric produces. (22) |
| **Champion / challenger** | The model that decides, and the candidate scored in shadow beside it. (16, 18) |
| **Checkpoint** | Where a streaming job stores offsets and state so it can resume after a crash. (11) |
| **CI / CD** | Continuous integration (test every change) and continuous delivery (every passing change is releasable). (23) |
| **ConfigMap** | A Kubernetes object holding configuration as key-value pairs. (21) |
| **Confusion matrix** | Counts of true positives, false positives, false negatives and true negatives. (13) |
| **Consumer group** | Kafka consumers sharing the work of a topic; each partition goes to one member. (10) |
| **Container** | An isolated Linux process with its own filesystem view, network and limits. (20) |
| **Coroutine** | A function defined with `async def` that can pause at `await`. (6) |
| **Counter** | A Prometheus metric that only increases; you usually query its `rate`. (22) |

## D to H

| Term | Meaning |
|---|---|
| **Dataclass** | A Python class whose fields are declared with type hints; `@dataclass` writes `__init__` and friends. (6) |
| **Decorator** | A function that wraps another; applied with `@name` above a definition, as in `@app.post`. (6, 17) |
| **Deployment (Kubernetes)** | Manages a set of identical pods and rolling updates. (21) |
| **Dictionary (dict)** | Python's hash map: key to value lookup in O(1) on average. (5, 7) |
| **Driver / executor** | Spark's planning process and its worker processes. (11) |
| **Early stopping** | Stop adding trees when the validation score has not improved for N rounds. (13, 15) |
| **Event time / processing time** | When something happened, versus when the system handled it. (9) |
| **Feature** | A number describing an example, given to the model. Ours: 21 per payment. (14) |
| **Feature store** | A system that defines features once and serves them consistently for training and serving. (14) |
| **f-string** | A Python string literal with `{expressions}` inside, prefixed with `f`. (5) |
| **Gauge** | A Prometheus metric that can go up and down. (22) |
| **GIL** | Python's global interpreter lock: one thread runs Python bytecode at a time per process. (6) |
| **Gradient boosting** | Boosting where each new tree fits the gradient (residuals) of the loss. (15) |
| **Hash (Redis)** | A key holding a small field-to-value map; we store one per account, role and bucket size. (12) |
| **Healthcheck / probe** | A periodic check that a container is alive (liveness) or ready for traffic (readiness). (17, 20, 21) |
| **HEXPIRE** | Redis 7.4 command that sets a TTL on individual hash fields. (12) |
| **Histogram (Prometheus)** | Counts of observations per bucket, used to compute percentiles later. (22) |
| **HPA** | Kubernetes HorizontalPodAutoscaler: scales replicas to keep a metric near a target. (21) |
| **Hyperparameter** | A setting chosen before training, such as `num_leaves`. (13, 15) |

## I to O

| Term | Meaning |
|---|---|
| **Idempotent** | Doing it twice has the same effect as doing it once. (9, 12) |
| **Image (Docker)** | A read-only, layered template from which containers are started. (20) |
| **Imbalance** | When one class is much rarer than the other: here about 1 fraud in 669. (13) |
| **Lazy evaluation** | Building a plan and computing only when a result is needed, as Spark does. (11) |
| **Leakage** | Using information at training time that would not exist at prediction time. (14) |
| **Lifespan** | FastAPI's startup and shutdown hook. (17) |
| **Little's law** | Requests in flight = arrival rate × time in system. (19) |
| **Log loss** | The loss for binary classification; punishes confident wrong answers heavily. (13) |
| **Micro-batch** | A small batch of new stream data processed on each trigger. (11) |
| **Namespace (Kubernetes)** | A named partition of a cluster; ours is `fraud`. (21) |
| **NodePort** | A Service type that opens the same port on every node. (21) |
| **NumPy vectorisation** | Applying an operation to a whole array in compiled code instead of a Python loop. (8) |
| **Offset** | A message's position in a Kafka partition. (10) |
| **Overfitting** | Learning noise in the training data so that new data is predicted worse. (13) |

## P to S

| Term | Meaning |
|---|---|
| **Partition (Kafka)** | An ordered, append-only log; a topic is split into several for parallelism. (10) |
| **Percentile (p95)** | The value below which 95% of observations fall. (19) |
| **Pipeline (Redis)** | Sending many commands in one round trip. (12) |
| **Pod** | The smallest Kubernetes unit: one or more containers sharing a network address. (21) |
| **Point-in-time rule** | Features for an event at time t use only closed buckets that started inside the window. (14) |
| **Precision / recall** | Of flagged items, the share that are fraud; of all fraud, the share flagged. (13) |
| **Precision at 80% recall** | Best precision achievable while catching at least 80% of fraud. Our headline metric. (13) |
| **Prefix sum** | Running totals that let you sum any range with one subtraction. (7) |
| **PromQL** | Prometheus's query language. (22) |
| **Pydantic** | A library that validates data using classes with type hints. (17) |
| **PR-AUC** | Area under the precision-recall curve, computed as average precision. (13) |
| **Registry (model)** | A catalogue of named, versioned models with tags and aliases. (16) |
| **Replica** | One of several identical copies of a service. (21) |
| **ROC-AUC** | Probability that a random positive is scored above a random negative; flatters on imbalanced data. (13) |
| **RocksDB state store** | Spark's on-disk store for large streaming state. (11) |
| **Service (Kubernetes)** | A stable name and load balancer in front of a set of pods. (21) |
| **Shadow deployment** | Running a new model on real traffic without using its decisions. (18) |
| **Shuffle** | Moving data between Spark executors so rows with the same key meet. (11) |
| **Skew (training-serving)** | Features computed differently in training and serving. (14) |
| **Stateful streaming** | Stream processing that remembers values across batches, such as running totals. (9, 11) |

## T to Z

| Term | Meaning |
|---|---|
| **Threshold** | The score above which a payment is flagged. Chosen on validation data and stored with the model. (13, 16) |
| **Throughput** | Work completed per unit of time, such as requests per second. (19) |
| **Time split** | Train on the past, validate and test on the future. (13) |
| **tmpfs / emptyDir** | An in-memory directory, empty on each start. (20, 21) |
| **Topic** | A named stream of messages in Kafka. (10) |
| **Transformation (Spark)** | A lazy operation such as `filter` or `groupBy` that builds a new DataFrame plan. (11) |
| **Trigger** | How often Structured Streaming runs a micro-batch: every 5 seconds here. (11) |
| **TTL** | Time to live: Redis deletes the key or field when it runs out. (12) |
| **Tumbling window** | Fixed-size, non-overlapping time windows. (9) |
| **Type hint** | An annotation like `x: float` describing expected types; not enforced at run time. (5) |
| **Utilisation** | Busy time divided by total time; latency explodes as it approaches 100%. (19) |
| **Virtual environment** | An isolated folder of installed Python packages for one project. (5) |
| **Watermark** | How long a streaming job waits for late events before finalising a window: 10 minutes here. (9, 11) |
| **Workflow (GitHub Actions)** | A YAML file defining triggers and jobs that GitHub runs automatically. (23) |
| **YAML anchor** | `&name` marks a block, `*name` reuses it, `<<:` merges it. (20) |
