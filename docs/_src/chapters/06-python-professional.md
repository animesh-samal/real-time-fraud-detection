---
title: "Python, Part 2: The Professional Toolkit"
part: 1
subtitle: Classes, dataclasses, decorators, concurrency, and the tools that keep code honest
minutes: 65
learn: read and write classes, dataclasses, properties and classmethods; understand decorators and context managers well enough to recognise them in FastAPI code; tell threads from async coroutines, and know when to use each; build command-line programs with argparse and logging; test code with pytest fixtures and fakes
---

## From scripts to systems

Chapter 5 covered the parts of Python you need to write a script. A system like this platform needs more: ways to bundle data with behaviour (classes), to add behaviour to functions without editing them (decorators), to clean up resources reliably (context managers), to do many things at once (threads and async), and to prove the code works (tests). These are the features that separate a notebook from a production service.

## Type hints

Most functions in the repository are annotated with types:

```python file=src/fraud/features.py
def online_features(tx: Mapping, bucket_values: Mapping[tuple[str, str], Sequence]) -> dict[str, float]:
```

Read it as: `tx` is any mapping (a dict or something dict-like), `bucket_values` maps a pair of strings to a sequence, and the function returns a dict from string to float. Python ignores hints at runtime, but they help in three ways: they document intent, editors use them for autocompletion, and checkers like `mypy` catch type mistakes before the code runs. Pydantic and FastAPI go further and *do* use hints at runtime, to validate data (Chapter 17).

A few forms you will meet:

| Hint | Means |
|---|---|
| `list[str]`, `dict[str, float]` | a list of strings; a dict from strings to floats |
| `tuple[float, float]` | exactly two floats |
| `str \| None` | a string or `None` (an "optional" value) |
| `Mapping`, `Sequence`, `Iterable` | any dict-like, list-like or loopable object (from `collections.abc`) |

:::python from __future__ import annotations
Every module in the repo starts with `from __future__ import annotations`. It tells Python to store type hints as plain text instead of evaluating them immediately. That lets a class refer to itself in its own hints (`def from_url(cls, url: str) -> FeatureStore:` inside `FeatureStore`), and makes importing slightly faster. It is a good habit for any modern codebase.
:::

## Classes: data plus behaviour

A **class** is a blueprint for objects that bundle data (attributes) with functions that act on it (methods). Here is the Redis feature reader, slightly simplified:

```python file=src/fraud/serving/feature_store.py
class FeatureStore:
    def __init__(self, client: redis.Redis):
        self.client = client

    @classmethod
    def from_url(cls, url: str) -> FeatureStore:
        return cls(redis.from_url(url, decode_responses=True, socket_timeout=0.25, socket_connect_timeout=1.0))

    async def ping(self) -> bool:
        try:
            return bool(await self.client.ping())
        except Exception:
            return False
```

- `__init__` is the **constructor**, run when you create an object: `store = FeatureStore(client)`. Its job is to set up the object's attributes.
- `self` is the object itself. `self.client = client` stores the client on this particular object; every method can reach it as `self.client`. Python passes `self` automatically: you call `store.ping()`, not `store.ping(store)`.
- `@classmethod` makes a method that receives the **class** (`cls`) instead of an instance. It is used here as an **alternative constructor**: `FeatureStore.from_url("redis://redis:6379/0")` builds the Redis client with production settings and returns a ready `FeatureStore`. Tests skip it and pass in a fake client directly, which is the whole point of separating the two.

Notice the timeouts: `socket_timeout=0.25` means "give up on a Redis call after 250 ms". In a service with a 100 ms budget, waiting forever on a stuck connection would be far worse than failing fast.

### Private by convention

Attributes that start with an underscore, like `self._models` and `self._stop` in `ModelStore`, are **private by convention**: "internal detail, do not touch from outside". Python does not enforce it, but every Python developer respects it.

## Dataclasses: classes for data

Many classes are mostly data. Writing `__init__`, a readable `__repr__` and equality by hand is tedious, so Python provides `@dataclass`:

```python file=src/fraud/features.py
@dataclass(frozen=True)
class Window:
    name: str
    seconds: int
    bucket_seconds: int
    granularity: str  # Redis hash suffix holding buckets of this size


WINDOWS = (
    Window("1h", 3600, 60, "m"),
    Window("24h", 86400, 3600, "h"),
)
```

From the annotated fields, `@dataclass` generates the constructor (so `Window("1h", 3600, 60, "m")` works), a readable printout (`Window(name='1h', seconds=3600, bucket_seconds=60, granularity='m')`) and equality comparison. `frozen=True` makes instances **immutable**: `w.seconds = 10` raises an error. Window definitions are shared by training and serving; freezing them guarantees nobody accidentally changes a window at runtime and quietly breaks the agreement between the two.

The training script uses a dataclass for results, and `asdict` to turn it into a dict for logging:

```python file=src/fraud/training/train.py
@dataclass
class EvalResult:
    precision_at_recall: float
    threshold_at_recall: float
    pr_auc: float
    ...

mlflow.log_metrics({f"test_{k}": float(v) for k, v in asdict(result).items()})
```

## Decorators

You have now seen `@dataclass`, `@classmethod` and, in FastAPI, `@app.post("/score")`. The `@` syntax is a **decorator**: a function that takes a function (or class) and returns a modified version.

```python
@app.get("/healthz")
async def healthz() -> dict:
    return {"status": "ok"}
```

is exactly the same as:

```python
async def healthz() -> dict:
    return {"status": "ok"}
healthz = app.get("/healthz")(healthz)
```

`app.get("/healthz")` returns a decorator that **registers** the function as the handler for `GET /healthz` and gives it back. Decorators are how frameworks let you declare behaviour next to the code it applies to, instead of in a separate configuration file.

:::python Writing your own decorator
```python
import functools, time

def timed(fn):
    @functools.wraps(fn)                # keep the original name and docstring
    def wrapper(*args, **kwargs):
        t0 = time.perf_counter()
        try:
            return fn(*args, **kwargs)
        finally:
            print(f"{fn.__name__} took {(time.perf_counter() - t0) * 1000:.2f} ms")
    return wrapper

@timed
def slow_sum(n):
    return sum(range(n))

slow_sum(10_000_000)
```
`wrapper` accepts any arguments (`*args, **kwargs`) and passes them through. `time.perf_counter()` is a high-resolution clock for measuring durations; the scoring service uses it for every latency metric.
:::

## Closures: functions that remember

A function defined inside another function can use the outer function's variables, even after the outer function has returned. That is a **closure**. The Spark job uses one to build a Redis writer for each bucket size:

```python file=src/fraud/streaming/feature_job.py
def make_sink(granularity: str):
    def write_partition(rows) -> None:
        import redis

        from fraud.streaming.redis_sink import write_buckets

        client = redis.from_url(REDIS_URL)
        write_buckets(client, ((r.role, r.account, r.bucket, r.cnt, r.total) for r in rows), granularity)
        client.close()

    def write_batch(batch: DataFrame, _batch_id: int) -> None:
        batch.foreachPartition(write_partition)

    return write_batch
```

`make_sink("m")` returns a `write_batch` function that "remembers" `granularity = "m"`; `make_sink("h")` returns one that remembers `"h"`. Spark calls whichever one it was given, with no idea a granularity exists. Notice also the imports *inside* `write_partition`: this function is shipped to Spark executor processes, and importing there makes sure the modules load where the function actually runs (Chapter 11).

## Context managers and with

Some resources must always be released: files closed, connections returned, locks unlocked. The `with` statement guarantees cleanup, even if an exception happens in the middle.

```python file=src/fraud/serving/feature_store.py
async with self.client.pipeline(transaction=False) as pipe:
    for role in ROLES:
        for w in WINDOWS:
            fields = [str(b) for b in bucket_range(ts, w)]
            pipe.hmget(redis_key(role, accounts[role], w.granularity), fields)
            plan.append((role, w.name))
    results = await pipe.execute()
```

The pipeline is opened, used, and automatically reset when the block ends. The `async with` form is the same idea for asynchronous code (below).

FastAPI's **lifespan** is a context manager written with a decorator:

```python file=src/fraud/serving/app.py
@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.features = feature_store or FeatureStore.from_url(...)
    app.state.models = model_store or ModelStore(...)
    app.state.models.start()
    yield
    app.state.models.stop()
    await app.state.features.close()
```

Everything before `yield` runs at startup; everything after runs at shutdown. The service runs "inside" the `yield`. This one function tells you the whole life of the service: connect to Redis, load models and start refreshing them, serve, then stop refreshing and close Redis.

## Doing several things at once

The scoring service must handle many requests at the same time, and keep refreshing its models in the background. Python offers three tools, and the platform uses two of them.

| Tool | What runs at once | Good for | In this repo |
|---|---|---|---|
| **Threads** (`threading`) | several functions, switched by the OS | waiting on I/O in code that is not async; background loops | `ModelStore` refresh loop |
| **Async coroutines** (`asyncio`) | many tasks on one thread, switched at each `await` | thousands of network waits at once | FastAPI handlers, Redis reads, the bridge |
| **Processes** (`multiprocessing`, uvicorn `--workers`) | several Python interpreters | CPU-heavy work, using many cores | `uvicorn --workers 2` |

Why not just use threads everywhere? Because of the **GIL**, the Global Interpreter Lock: in standard CPython, only one thread executes Python code at a time. Threads still help when they spend most of their time *waiting* (for a network, a disk, a timer), because waiting releases the GIL. For CPU-bound work you need separate processes. Recent Python versions offer an experimental build without the GIL, but the advice above still holds for production code today.

### A background thread

```python file=src/fraud/serving/models.py
def start(self) -> None:
    self.refresh()
    if self.refresh_seconds > 0:
        self._thread = threading.Thread(target=self._loop, daemon=True, name="model-refresh")
        self._thread.start()

def stop(self) -> None:
    self._stop.set()

def _loop(self) -> None:
    while not self._stop.wait(self.refresh_seconds):
        self.refresh()
```

`threading.Thread(target=self._loop)` creates a thread that runs `_loop`. `daemon=True` means the thread will not keep the program alive at exit. The clever line is `while not self._stop.wait(self.refresh_seconds)`: `Event.wait(30)` sleeps for up to 30 seconds *but wakes immediately* if someone calls `self._stop.set()`. It returns `True` if the event was set, `False` on timeout. So the loop refreshes every 30 seconds and exits promptly on shutdown, instead of being stuck in a `time.sleep(30)`.

### async and await

Now the main event. A **coroutine** is a function defined with `async def`. Calling it does not run it; it creates a task that an **event loop** runs. Inside, `await something` means: "this will take a while (a network reply, a timer). Pause me, and let the event loop run other tasks until it is ready."

That is how one Python thread can serve hundreds of concurrent requests: most of a request's life is spent waiting for Redis, and during each wait the loop serves someone else. The simulation shows the difference. Each request needs 1 ms of CPU, then a 6 ms Redis wait, then 1 ms of CPU.

[[sim:eventloop]]

With synchronous code, the CPU sits idle during every wait. With async, waits overlap, and throughput multiplies, even though there is still only one thread.

The bridge uses async to keep 64 HTTP requests in flight at once:

```python file=src/fraud/serving/consumer.py
async def score_batch(client, url, events, sem, retries=2, backoff=0.05) -> list[dict]:
    async def one(ev: dict) -> dict | None:
        async with sem:
            for attempt in range(retries + 1):
                try:
                    r = await client.post(url, json=ev)
                    ...
                    r.raise_for_status()
                    CONSUMED.labels(status="ok").inc()
                    result = r.json()
                    record_outcome(result, ev.get("is_fraud"))  # live precision/recall counters
                    return {**result, "label": ev.get("is_fraud")}
                except (httpx.TransportError, httpx.HTTPStatusError) as exc:
                    ...  # retry transient errors after backoff * 2**attempt seconds
                    CONSUMED.labels(status="error").inc()
                    return None

    return [r for r in await asyncio.gather(*(one(e) for e in events)) if r is not None]
```

- `asyncio.gather(*tasks)` starts all the coroutines together and waits for all of them, returning their results in order.
- An `asyncio.Semaphore(64)` is a counter of permits. `async with sem:` takes a permit (waiting if none is free) and returns it at the end. So even if a batch holds 500 events, at most 64 requests are in flight: enough to keep the API busy, not so many that it is flooded.
- `r.raise_for_status()` turns a 4xx or 5xx response into an exception, so failures are counted as errors. Timeouts and 5xx responses are retried a couple of times, waiting twice as long each time (**exponential backoff**), so a briefly overloaded API gets room to recover.
- This sends one request per event. By default the bridge now groups events into calls to `/score/batch` instead (Chapter 19 measures why); `score_batch` remains the fallback that isolates a bad event.

And one bridge between the two worlds: the Kafka client library is not async, so the bridge runs its blocking `consume` call in a helper thread with `await asyncio.to_thread(consumer.consume, 500, 0.5)`. The event loop stays free while the thread waits for messages.

:::warn Never block the event loop
Inside an `async def`, a slow *non-awaited* call (`time.sleep(1)`, a big computation, a synchronous network call) freezes every other request on that worker. The scoring handler calls `champion.predict(x)` directly, which is fine because LightGBM predicts one row in tens of microseconds, and because it uses `num_threads=1` to avoid spinning up thread pools per call. A model that took 20 ms per prediction would need to run in a thread pool (`await asyncio.to_thread(...)`) or a separate process.
:::

## Command-line programs: argparse

Every program in the repo is configured through command-line arguments with environment-variable defaults. Python's `argparse` turns `sys.argv` (the raw list of words typed after the program name) into a tidy object:

```python file=src/fraud/training/train.py
p = argparse.ArgumentParser(description=__doc__)
p.add_argument("--data", help="PaySim CSV or generated parquet. Omit to generate synthetic data.")
p.add_argument("--rows", type=int, default=1_000_000, help="Rows to generate when --data is omitted.")
p.add_argument("--profile", choices=sorted(PROFILES), default="baseline")
p.add_argument("--register", action="store_true", help="Register in the MLflow model registry.")
p.add_argument("--alias", action="append", default=[], help="Registry alias to set, e.g. champion. Repeatable.")
args = p.parse_args()
```

- `type=int` converts the text to a number and rejects non-numbers.
- `choices=` limits the allowed values (`baseline` or `deep`).
- `action="store_true"` makes a flag with no value: present means `True`.
- `action="append"` lets an option repeat: `--alias champion --alias latest` gives `["champion", "latest"]`.
- `description=__doc__` reuses the module's docstring (the string at the top of the file) as the help text.

Run `python -m fraud.training.train --help` and you get a full help page for free. Command-line options in the code use hyphens (`--target-recall`); argparse converts them to underscores for Python (`args.target_recall`).

## Logging, not print

Services use the `logging` module instead of `print`:

```python file=src/fraud/producer.py
log = logging.getLogger("producer")
...
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
log.info("replaying %d transactions to %s at %s ev/s", len(records), topic, rate or "max")
log.warning("delivery failed: %s", err)
```

Logs have **levels** (DEBUG, INFO, WARNING, ERROR, CRITICAL) that can be filtered without changing code, and a consistent **format** with a timestamp and the logger's name. Note the `%s` placeholders with arguments passed separately instead of an f-string: the message is only formatted if that level is actually enabled, which saves work in hot paths like the bridge's per-event `log.debug`.

## Files and paths: pathlib

```python file=src/fraud/training/train.py
out = Path(args.out)
out.mkdir(parents=True, exist_ok=True)
booster.save_model(out / f"{args.profile}.txt", num_iteration=booster.best_iteration)
(out / f"{args.profile}_metrics.json").write_text(json.dumps(summary, indent=2))
```

`pathlib.Path` represents file paths as objects. The `/` operator joins path parts correctly on every operating system, `mkdir(parents=True, exist_ok=True)` is the Python version of `mkdir -p`, and `.write_text()` / `.read_text()` handle opening and closing for you. `Path.rglob("model.txt")` (used in `models.py` to find a downloaded model) searches recursively.

## Testing with pytest

Tests are small programs that check other programs. The repository's tests live in `tests/` and run with `pytest`:

```python file=tests/conftest.py
@pytest.fixture(scope="session")
def small_df() -> pd.DataFrame:
    # Dense: many events per account per day so rolling windows are non-trivial.
    return paysim.generate(n=60_000, n_steps=72, fraud_rate=0.01, seed=3)
```

A **fixture** provides something a test needs. Any test function with a parameter named `small_df` receives this DataFrame automatically. `scope="session"` builds it once and shares it across all tests, because generating 60,000 rows is too slow to repeat.

The most important test in the repository checks that training and serving compute **identical features**:

```python file=tests/test_features.py
def test_offline_matches_online(small_df):
    offline = offline_features(small_df)
    store = build_store(small_df)
    ...
    for i in idx:
        tx = small_df.iloc[i].to_dict()
        online = online_features(tx, fetch(store, tx))
        np.testing.assert_allclose(
            [online[n] for n in FEATURE_NAMES], offline.iloc[i].to_numpy(), rtol=1e-9, atol=1e-4, err_msg=f"row {i}"
        )
```

Chapter 14 explains why this matters so much. The tests for the Redis writer and the API use **fakes**: `fakeredis`, an in-memory imitation of Redis, so the tests run in seconds without a real server. This is why the API code accepts a `feature_store` argument in `create_app(...)`: production passes a real one, tests pass a fake. The pattern is called **dependency injection**.

:::try Run, break and fix a test
```bash
pytest -q                              # all tests
pytest -q tests/test_features.py -k offline   # one test, by name
```

Now open `src/fraud/features.py` and, in `bucket_range`, change `hi = math.floor(ts / b) - 1` to `hi = math.floor(ts / b)`. Run the feature tests again: seven of eight fail. `test_bucket_range_bounds` catches the online path letting an event see its own, still-open bucket, which is the leakage Chapter 14 is about, and `test_offline_matches_online` catches that serving no longer computes the same features as training. Undo the change with `git restore src/fraud/features.py`.
:::

## Linting: ruff

`ruff check src tests` runs a **linter**, a program that reads code and reports likely bugs and style problems without running it: unused imports, undefined names, mutable default arguments (rule family `B`), outdated syntax (`UP`). CI runs it on every change. A linter is a free code reviewer that never gets tired.

## Summary

- Type hints document intent; Pydantic and FastAPI turn them into runtime validation.
- Classes bundle data and behaviour; `@classmethod` gives alternative constructors; dataclasses remove boilerplate, and `frozen=True` makes shared definitions immutable.
- Decorators wrap or register functions; closures remember their surroundings; `with` guarantees cleanup.
- Threads suit background waiting; async suits many concurrent network waits on one thread; processes use many cores. Never block the event loop.
- argparse, logging and pathlib are the standard toolkit for programs; pytest fixtures and fakes make fast, reliable tests.

## Watch

[[video:oAkLSJNr5zY|AsyncIO, Complete Guide to Asynchronous Programming with Animations|Corey Schafer|English|long]]
[[video:iukOehU5aF4|Python FastAPI Tutorial, Full Course for Beginners|Corey Schafer|English|long]]
[[video:0agqy3Oi2P8|Python Asyncio Tutorial: Asynchronous Programming for Beginners|CodeLucky|English|medium]]

## Certification

[[cert:PCAP, Certified Associate in Python Programming|Python Institute|https://pythoninstitute.org/pcap|Covers modules, exceptions, strings, and object-oriented programming: the material of this chapter.]]

## Exercises

:::exercise Frozen on purpose
What happens if someone runs `WINDOWS[0].seconds = 1800` in the scoring service? Why is that better than the alternative?
???
It raises `dataclasses.FrozenInstanceError`. Without `frozen=True`, the change would silently succeed, and the service would compute 30-minute features for a model trained on 60-minute features. The model would keep returning scores, just wrong ones, which is the worst kind of bug. Failing loudly is a feature.
:::

:::exercise Rewrite without a decorator
Rewrite this using plain function calls instead of the `@` syntax:

```python
@app.get("/healthz")
async def healthz() -> dict:
    return {"status": "ok"}
```
???
```python
async def healthz() -> dict:
    return {"status": "ok"}

healthz = app.get("/healthz")(healthz)
```
`app.get("/healthz")` returns a decorator; calling it with the function registers the route and returns the function.
:::

:::exercise Async or not?
For each task, choose async, a thread, or a separate process: (a) waiting for 500 HTTP responses at once; (b) retraining a LightGBM model on 1M rows while the API keeps serving; (c) checking the MLflow registry every 30 seconds inside the API, using a library that is not async.
???
(a) async: many concurrent network waits on one thread is exactly what it is for. (b) a separate process (in practice a separate container or Job): training is CPU-heavy and would starve the API's event loop and fight the GIL. (c) a thread: the MLflow client blocks while waiting for the network; a daemon thread lets it wait without blocking the event loop. That is exactly what `ModelStore` does.
:::

:::exercise Write a fixture
Write a pytest fixture called `tiny_df` that generates 2,000 rows with seed 1, and a test that asserts every `tx_id` is unique.
???
```python
import pytest
from fraud import paysim

@pytest.fixture
def tiny_df():
    return paysim.generate(n=2_000, seed=1)

def test_tx_ids_unique(tiny_df):
    assert tiny_df["tx_id"].is_unique
```
`generate` builds ids with `f"tx{i:09d}"` after sorting, so they are unique by construction; the test protects that property if someone changes the generator later.
:::

:::exercise The semaphore
In `score_batch`, what would happen if you removed `async with sem:` and Kafka delivered a batch of 500 events?
???
All 500 HTTP requests would start at once. The bridge's connection pool is limited to `CONCURRENCY` connections, so most would queue inside httpx, and the API would receive a sudden spike that pushes its latency up. Worse, any requests that wait longer than the 2-second client timeout would fail. The semaphore keeps a steady, bounded amount of work in flight: a simple form of **backpressure** (Chapter 9).
:::
