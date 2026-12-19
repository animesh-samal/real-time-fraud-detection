---
title: FastAPI, the Scoring Service
part: 4
subtitle: Turning a model into a fast, validated, observable web API
minutes: 55
learn: explain ASGI and where FastAPI, Starlette, Pydantic and uvicorn fit; define routes and request and response models; understand validation errors (422), HTTPException (503), lifespan startup and shutdown, application state, background tasks and dependency-free testing with TestClient; return per-prediction explanations with SHAP; read app.py end to end and trace one request through it
---

## From a function to a service

At the end of Part 3 we have a function, roughly `score = model.predict(features(payment))`. A payment system written in Java, running on other machines, cannot call a Python function. It can, however, send an HTTP request (Chapter 3). So we wrap the function in a **web API**: a program that listens on a port, accepts JSON over HTTP, and answers with JSON.

Python has had web frameworks for decades: Django (2005) for full websites, Flask (2010) for small services. In 2018 Sebastián Ramírez released **FastAPI**, which combined three ideas and became one of the most popular Python frameworks within a few years:

1. **Type hints drive everything.** You declare the shape of the request with a Python class; FastAPI validates incoming JSON against it, converts types, and produces clear errors.
2. **Async first.** Built on **ASGI**, so one process can handle many requests concurrently while they wait on I/O (Chapter 6).
3. **Automatic documentation.** Every endpoint appears in an interactive page at `/docs`, generated from the same type hints (the OpenAPI standard).

## The layers

:::figure The serving stack, from the socket to your function
<svg viewBox="0 0 720 230" width="720">
<g font-family="Inter, sans-serif" font-size="13">
<rect x="60" y="14" width="600" height="38" rx="10" fill="#e11d48"/><text x="360" y="38" text-anchor="middle" fill="#fff" font-weight="700">your code: score(), healthz(), readyz() ...</text>
<rect x="60" y="60" width="600" height="38" rx="10" fill="#f43f5e"/><text x="360" y="84" text-anchor="middle" fill="#fff" font-weight="700">FastAPI: routes, validation, docs, dependency wiring</text>
<rect x="60" y="106" width="290" height="38" rx="10" fill="#fb7185"/><text x="205" y="130" text-anchor="middle" fill="#fff" font-weight="700">Starlette: HTTP toolkit</text>
<rect x="370" y="106" width="290" height="38" rx="10" fill="#fb7185"/><text x="515" y="130" text-anchor="middle" fill="#fff" font-weight="700">Pydantic: data validation</text>
<rect x="60" y="152" width="600" height="38" rx="10" fill="#fda4af"/><text x="360" y="176" text-anchor="middle" fill="#881337" font-weight="700">ASGI interface (async def app(scope, receive, send))</text>
<rect x="60" y="198" width="600" height="30" rx="10" fill="#ffe4e6" stroke="#fda4af"/><text x="360" y="218" text-anchor="middle" fill="#881337" font-weight="700">uvicorn: the server process, sockets, event loop, workers</text>
</g>
</svg>
:::

- **uvicorn** is the **server**: it opens the TCP port, parses HTTP, runs the asyncio event loop, and calls the application for each request.
- **ASGI** (Asynchronous Server Gateway Interface) is the contract between server and application, the async successor to WSGI. Any ASGI server can run any ASGI app.
- **Starlette** provides the HTTP machinery: requests, responses, routing, background tasks, test client.
- **Pydantic** validates and converts data using classes with type hints.
- **FastAPI** ties them together.

In Compose, the container runs:

```yaml file=docker-compose.yml
command: ["uvicorn", "fraud.serving.app:app", "--host", "0.0.0.0", "--port", "8000",
          "--workers", "2", "--no-access-log"]
```

`fraud.serving.app:app` means "import the module `fraud.serving.app` and use its variable `app`". `--host 0.0.0.0` listens on all network interfaces, needed inside a container (Chapter 3). `--workers 2` starts two separate processes, each with its own event loop and its own copy of the models, so the service can use two CPU cores despite Python's GIL. `--no-access-log` skips a log line per request, which matters at hundreds of requests per second.

## Request and response models

```python file=src/fraud/serving/app.py
TxType = Literal["PAYMENT", "TRANSFER", "CASH_OUT", "DEBIT", "CASH_IN"]
AccountId = Annotated[str, Field(min_length=1, max_length=128)]


class Transaction(BaseModel):
    tx_id: AccountId
    ts: float = Field(gt=0, description="Event time, epoch seconds")
    type: TxType
    amount: float = Field(ge=0)
    name_orig: AccountId
    old_balance_orig: float = 0.0
    new_balance_orig: float = 0.0
    name_dest: AccountId
    old_balance_dest: float = 0.0
    new_balance_dest: float = 0.0


class ScoreResponse(BaseModel):
    tx_id: str
    score: float
    is_fraud: bool
    threshold: float
    model_version: str
```

A Pydantic model is a class inheriting from `BaseModel` whose attributes are declared with type hints:

- `tx_id: AccountId` is a required string of 1 to 128 characters. `Annotated[str, Field(...)]` attaches constraints to a type once, so every id field reuses them. The upper bound matters because ids become Redis keys.
- `type: TxType` only accepts the five PaySim transaction types. `Literal[...]` lists the allowed values; anything else, such as `"WIRE"`, is rejected. Without it, an unknown type would silently become `type_code = -1`, a value the model never saw in training.
- `old_balance_orig: float = 0.0` is optional, defaulting to 0.
- `Field(ge=0)` adds a constraint: greater than or equal to 0. A negative amount is rejected. `Field(gt=0)` on `ts` rejects a missing-looking timestamp of 0.
- `Field(description=...)` documents the field in `/docs`.

Pydantic also **coerces** sensible inputs: the JSON string `"181"` for `amount` becomes the float `181.0`. Pydantic v2 (2023) rewrote its core in Rust, making validation fast enough that it rarely shows up in latency profiles.

When validation fails, FastAPI answers **422 Unprocessable Entity** with a precise description of every problem, before your function runs. Chapter 3's HTTP simulation showed these responses.

## Routes

```python file=src/fraud/serving/app.py
@app.post("/score", response_model=ScoreResponse, dependencies=[Depends(require_api_key)])
async def score(
    tx: Transaction, request: Request, background: BackgroundTasks, explain: bool = False
) -> ScoreResponse:
```

- `@app.post("/score", ...)` is a **decorator** that registers the function as the handler for `POST /score`. A decorator is a function that takes a function and returns it (possibly modified); the `@` syntax applies it at definition time.
- `async def` makes the handler a **coroutine**, so it can `await` the Redis fetch without blocking other requests.
- FastAPI reads the **parameter types** to decide what to inject: `tx: Transaction` means "parse the JSON body into a Transaction"; `request: Request` means "give me the raw request object"; `background: BackgroundTasks` means "give me a list of tasks to run after responding"; `explain: bool = False` is a query parameter. `dependencies=[...]` runs the optional API-key check first (below).
- `response_model=ScoreResponse` validates and documents the output.

The health endpoints are simpler:

```python file=src/fraud/serving/app.py
@app.get("/healthz")
async def healthz() -> dict:
    return {"status": "ok"}

@app.get("/readyz")
async def readyz(request: Request) -> dict:
    ready = request.app.state.models.get("champion") is not None and await request.app.state.features.ping()
    if not ready:
        raise HTTPException(503, "not ready")
    return {"status": "ready"}
```

Returning a dict produces a JSON response with status 200. `raise HTTPException(503, "not ready")` stops the handler and returns an error response with that status and message. The difference between the two is important for Kubernetes (Chapter 21):

- **Liveness** (`/healthz`): "is the process alive?" If it fails, restart the container. It deliberately checks nothing external: a Redis outage should not make Kubernetes kill healthy API processes.
- **Readiness** (`/readyz`): "can it serve traffic right now?" A model must be loaded and Redis must answer `PING`. If not, stop sending it requests, but do not restart it.

## Startup and shutdown: lifespan

Loading models and connecting to Redis should happen once per process, at startup, not on every request. FastAPI's **lifespan** handler does this:

```python file=src/fraud/serving/app.py
@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.features = feature_store or FeatureStore.from_url(os.getenv("REDIS_URL", "redis://localhost:6379/0"))
    app.state.models = model_store or ModelStore(...)
    app.state.models.start()
    yield
    app.state.models.stop()
    await app.state.features.close()

app = FastAPI(title="Fraud scoring", version="1.0.0", lifespan=lifespan)
```

`@asynccontextmanager` turns a generator function with one `yield` into a context manager: code before `yield` runs at startup, code after runs at shutdown. The app serves requests while the function is paused at `yield`. `app.state` is a free-form namespace for objects shared by all requests; handlers reach it through `request.app.state`.

`feature_store or FeatureStore.from_url(...)`: the `or` operator returns its left side if it is truthy, otherwise the right side. So tests can pass in a fake feature store, and production builds a real one. This **dependency injection** through function parameters is why the whole app is built inside a factory function, `create_app(feature_store=None, model_store=None)`.

## One request, line by line

```python file=src/fraud/serving/app.py
t0 = time.perf_counter()
models: ModelStore = request.app.state.models
champion = models.get("champion")
if champion is None:
    m.REQUESTS.labels(status="no_model").inc()
    raise HTTPException(503, "champion model not loaded")
event = tx.model_dump()
try:
    buckets = await request.app.state.features.fetch(event)
except Exception as exc:
    m.REQUESTS.labels(status="feature_error").inc()
    log.warning("feature fetch failed for %s: %s", tx.tx_id, exc)
    raise HTTPException(503, "feature store unavailable") from exc
t1 = time.perf_counter()
m.FEATURE_LATENCY.observe(t1 - t0)

x = to_vector(online_features(event, buckets), champion.feature_names)
s = champion.predict(x)
m.INFERENCE_LATENCY.labels(role="champion").observe(time.perf_counter() - t1)
decision = _record("champion", s, champion.threshold)
background.add_task(shadow_score, models, x, np.array([s]), np.array([decision]))

reasons = None
if explain:
    reasons = [Reason(feature=f, contribution=c) for f, c in champion.explain(x)]

m.REQUESTS.labels(status="ok").inc()
m.LATENCY.observe(time.perf_counter() - t0)
observe_event_age(tx.ts)
return ScoreResponse(
    tx_id=tx.tx_id,
    score=s,
    is_fraud=decision,
    threshold=champion.threshold,
    model_version=champion.version,
    reasons=reasons,
)
```

1. `time.perf_counter()` is a high-resolution clock for measuring durations (never use `time.time()` for that; it can jump when the system clock is adjusted).
2. No champion loaded yet? Answer **503 Service Unavailable**: the caller should retry or fall back, and the metric records why.
3. `tx.model_dump()` converts the Pydantic object to a plain dict.
4. Fetch the bucket values from Redis (one pipelined round trip, Chapter 12). Any failure is logged and becomes a 503 whose message reveals nothing internal. `raise ... from exc` chains the original exception so tracebacks show the root cause.
5. Build the 21 features in the champion's expected order and predict.
6. `_record` compares the score with the threshold, counts the decision in Prometheus, and returns it.
7. `background.add_task(...)` schedules the challenger's shadow score to run **after the response has been sent** (Chapter 18). The caller never waits for it. It takes arrays because the batch endpoint shadows many rows at once; a single request passes arrays of one.
8. Explanations only when asked for (below).
9. Record latency and the event's age (time from its event time to now), and return. FastAPI serialises the `ScoreResponse` to JSON.

What does a payment system do with a 503? That is a business choice: typically, **fail open** (approve, maybe with a lower limit) for small amounts and **fail closed** (hold for review) for large ones. The API's job is to fail fast and clearly, which is why Redis has a 250 ms socket timeout.

The simulation traces a request through these steps. Toggle failures and compare shadow scoring in the background with doing it inline.

[[sim:request]]

## Testing without servers

```python file=tests/test_api.py
@pytest.fixture
def client(model_dir, monkeypatch):
    monkeypatch.delenv("MLFLOW_TRACKING_URI", raising=False)
    store = ModelStore("fraud-lgbm", {"champion": "champion", "challenger": "challenger"}, str(model_dir), 0)
    features = FeatureStore(fakeredis.FakeAsyncRedis(decode_responses=True))
    with TestClient(create_app(features, store)) as c:
        yield c
```

- A **pytest fixture** is a function that prepares something a test needs; tests receive it by naming it as a parameter. `yield` hands over the client and, after the test, runs the cleanup (closing the `with` block, which triggers the lifespan shutdown).
- `monkeypatch.delenv` removes an environment variable for the duration of the test, so the model store uses the local directory instead of MLflow.
- `fakeredis.FakeAsyncRedis` is an in-memory imitation of Redis: no server needed.
- `TestClient` calls the ASGI app directly, in-process, without opening a port.

Then tests read like plain HTTP:

```python file=tests/test_api.py
def test_validation(client):
    assert client.post("/score", json={**TX, "amount": -1}).status_code == 422
```

`{**TX, "amount": -1}` copies the `TX` dict and overrides one key: dict unpacking, the dictionary cousin of `**kwargs`.

## Explaining a score

A fraud analyst who sees "0.93, blocked" will ask *why*. Add `?explain=true` to the request and the response carries the top three risk drivers. For the README's sample transfer, scored by a deep model trained on 200,000 synthetic rows:

```json
"score": 0.016,
"is_fraud": false,
"reasons": [
  {"feature": "orig_balance_error", "contribution": 3.11},
  {"feature": "type_code", "contribution": 2.09},
  {"feature": "amount", "contribution": 0.53}
]
```

Large positive contributions and a low score are not a contradiction. Contributions are added to a **bias** term, the model's starting point before it looks at any feature, and with fraud at roughly 1 in 668 that starting point is very negative in log-odds. The reasons say what moved *this* payment towards fraud; the score says whether it moved far enough.

```python file=src/fraud/serving/models.py
def explain(self, x: np.ndarray, top: int = 3) -> list[tuple[str, float]]:
    contrib = self.booster.predict(x, num_threads=1, pred_contrib=True)[0][:-1]
    order = np.argsort(contrib)[::-1][:top]
    return [(self.feature_names[i], float(contrib[i])) for i in order if contrib[i] > 0]
```

- `pred_contrib=True` makes LightGBM return **SHAP values** instead of a score: one number per feature saying how much that feature moved this prediction away from the average, in log-odds. They add up, with the bias term in the last column, to the model's raw output. LightGBM computes them with **TreeSHAP**, an exact algorithm for tree models, so no extra library is needed.
- Only positive contributions are returned: they are the features that made the payment look *riskier*.
- `explain: bool = False` in the route's signature is a **query parameter**: FastAPI reads it from `?explain=true` and validates it as a boolean.
- It is opt-in for a reason. Measured on the deep model, a plain prediction takes about 0.03 ms and the SHAP call about 1.5 ms, fifty times more. That is affordable for an analyst's screen, but not something to pay on every one of 500 payments a second.

## An optional API key: dependencies

```python file=src/fraud/serving/app.py
def require_api_key(authorization: str | None = Header(default=None, include_in_schema=False)) -> None:
    expected = os.getenv("SCORING_API_KEY")
    if not expected:
        return
    scheme, _, token = (authorization or "").partition(" ")
    if scheme.lower() != "bearer" or not secrets.compare_digest(token.encode(), expected.encode()):
        raise HTTPException(401, "missing or invalid API key", headers={"WWW-Authenticate": "Bearer"})

@app.post("/score", response_model=ScoreResponse, dependencies=[Depends(require_api_key)])
```

- A **dependency** is a function FastAPI runs before the route. `Depends(require_api_key)` attaches it; if it raises, the route never runs. Dependencies are how FastAPI shares checks such as authentication, database sessions or rate limits across routes without repeating code.
- `Header(...)` tells FastAPI to read the parameter from the `Authorization` request header.
- `secrets.compare_digest` compares in **constant time**. An ordinary `==` stops at the first different character, so an attacker timing many requests could guess a key one character at a time.
- The check is off unless `SCORING_API_KEY` is set, and it only guards `/score`: Kubernetes probes and Prometheus must keep working without credentials. Real deployments usually authenticate at the ingress or service mesh instead (mTLS, OAuth 2.0); this covers the ones without.

A second guard caps the **size of a request body**. Pydantic limits a batch to 1,000 events, but only after the whole body has been read into memory and parsed, so a client could still send 500 MB of JSON and make the service hold it. `BodySizeLimit` is a small **ASGI middleware**, code that wraps the whole application and sees every request first. It rejects a body over 1 MB (`MAX_BODY_BYTES`) with **413 Content Too Large**: at once when the `Content-Length` header says so, and otherwise by counting bytes as they arrive, because a chunked upload need not declare its length. A full batch of 1,000 realistic events is about 270 KB, so legitimate callers never meet the limit.

## The bridge: the API's main customer

In the running platform, most requests come from `consumer.py`, the **bridge** that reads payments from Kafka and calls the API (Chapter 6 covered its asyncio design). Note four choices: `httpx.AsyncClient(timeout=2.0, limits=...)` reuses up to 64 keep-alive connections (Chapter 3); `asyncio.Semaphore(64)` caps requests in flight so the API is not flooded; transient failures (5xx, timeouts) are retried twice with exponential backoff; and anything else is counted and skipped rather than retried forever, so one bad message cannot stall the stream (Chapter 10).

## Try it on the platform

:::try Drive the API by hand
1. Open the interactive docs at [localhost:8000/docs](http://localhost:8000/docs). Expand **POST /score**, click **Try it out**, edit the example, and **Execute**. Look at the generated `curl` command and the response.
2. Send an invalid request: set `"amount": -5`, set `"type": "WIRE"` and remove `"name_dest"`. Read the 422 body: one entry per problem, with its location.
3. Score the same payment with `explain` set to `true` and read the `reasons`.
4. Compare `/healthz` and `/readyz`. Stop Redis (`docker compose stop redis`) and check both again: healthz stays 200, readyz becomes 503. Start Redis again.
5. Look at `/models` and `/metrics`. Find `fraud_score_latency_seconds_bucket` lines; Chapter 22 explains how Grafana turns them into percentiles.
6. Run the API tests: `pytest tests/test_api.py -v`.
:::

## Summary

- FastAPI = Starlette (HTTP) + Pydantic (validation) + type-hint-driven routing and docs, on ASGI, served by uvicorn.
- Pydantic models declare request and response shapes; invalid input gets an automatic 422.
- Routes are async functions registered with decorators; parameter types decide what FastAPI injects.
- Lifespan loads models and connections once per worker; `app.state` shares them; `create_app` allows injecting fakes.
- Errors become clear status codes (503 for no model or no Redis); liveness and readiness are different questions.
- Background tasks run after the response, keeping shadow scoring off the critical path.
- `TestClient` and `fakeredis` test the whole app in-process.

## Watch

[[video:tLKKmouUams|FastAPI Course for Beginners|freeCodeCamp.org|English|long]]
[[video:iukOehU5aF4|Python FastAPI Tutorial (Full Course)|Corey Schafer|English|long]]
[[video:-MTSQjw5DrM|RESTful APIs in 100 Seconds|Fireship|English|2 min]]

## Certification

[[cert:PCAP: Certified Associate Python Programmer|Python Institute|https://pythoninstitute.org/pcap|There is no official FastAPI certificate; solid Python fundamentals (classes, decorators, exceptions, modules) are what FastAPI code relies on, and PCAP tests exactly those.]]

## Exercises

:::exercise Status codes
Which status code does the API return for: (a) a valid payment with the champion loaded and Redis healthy; (b) `"amount": "lots"`; (c) Redis timing out; (d) `GET /score`; (e) `POST /scores`?
???
(a) 200. (b) 422: "lots" cannot be parsed as a float. (c) 503 with "feature store unavailable". (d) 405 Method Not Allowed: the path exists but only for POST. (e) 404 Not Found.
:::

:::exercise Add a field
The bank wants to send an optional `channel` field ("app", "web" or "branch") without breaking existing callers. Write the Pydantic field.
???
`channel: Literal["app", "web", "branch"] | None = None`, with `from typing import Literal`. Existing callers that omit it still validate; invalid values get a 422. (To use it in the model, it would also need to become a feature in `features.py`, with retraining.)
:::

:::exercise Liveness mistake
A teammate changes `/healthz` to also ping Redis "to be thorough". Redis restarts for 20 seconds. What happens in Kubernetes?
???
Every scoring pod's liveness probe fails at once, so Kubernetes restarts all of them. When Redis returns, the pods are still restarting and reloading models, extending the outage far beyond 20 seconds. Liveness should only check the process itself; dependency checks belong in readiness, which merely removes pods from the load balancer temporarily.
:::

:::exercise Background versus await
Why is the shadow score added with `background.add_task` rather than awaited before returning? What is the cost?
???
Awaiting it would add the challenger's inference time to every response, so the caller would pay for an experiment that does not affect the decision. Background tasks run after the response is sent. The cost: the worker still spends CPU on it, so throughput capacity is slightly reduced, and if the process crashes right after responding, that shadow result is lost (acceptable for monitoring data).
:::

:::exercise Read the factory
Explain why `app = create_app()` at the bottom of `app.py` does not connect to Redis at import time, even though `create_app` refers to `FeatureStore.from_url`.
???
`FeatureStore.from_url` is called inside `lifespan`, which only runs when the server starts the application (or when a `TestClient` enters its `with` block), not when the module is imported. Importing the module just defines functions and builds the FastAPI object. That keeps imports cheap and lets tests inject fakes before anything connects.
:::
