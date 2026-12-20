"""FastAPI scoring service.

The champion decides. The challenger, when loaded, scores the same features after the
response is sent, so shadow scoring adds no latency to the caller.
"""

from __future__ import annotations

import asyncio
import logging
import os
import secrets
import time
from contextlib import asynccontextmanager
from typing import Annotated, Literal

import numpy as np
from fastapi import BackgroundTasks, Depends, FastAPI, Header, HTTPException, Request
from fastapi.responses import Response
from prometheus_client import CONTENT_TYPE_LATEST, CollectorRegistry, generate_latest, multiprocess
from pydantic import BaseModel, Field

from fraud.features import online_features, to_vector
from fraud.serving import metrics as m
from fraud.serving.feature_store import FeatureStore
from fraud.serving.models import ModelStore

logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO"), format="%(asctime)s %(levelname)s %(name)s %(message)s")
log = logging.getLogger("scoring")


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


class Reason(BaseModel):
    feature: str
    contribution: float = Field(description="SHAP contribution to the score, in log-odds")


class ScoreResponse(BaseModel):
    tx_id: str
    score: float
    is_fraud: bool
    threshold: float
    model_version: str
    reasons: list[Reason] | None = Field(default=None, description="Top risk drivers, when explain=true")


class BatchRequest(BaseModel):
    transactions: list[Transaction] = Field(min_length=1, max_length=1000)


class BatchResponse(BaseModel):
    results: list[ScoreResponse]


def _record(role: str, score: float, threshold: float) -> bool:
    decision = score >= threshold
    m.PREDICTIONS.labels(role=role, decision="fraud" if decision else "legit").inc()
    m.SCORE.labels(role=role).observe(score)
    return decision


def store_version(store: ModelStore, role: str) -> str | None:
    model = store.get(role)
    return model.version if model else None


async def shadow_score(
    store: ModelStore, x: np.ndarray, champion_scores: np.ndarray, champion_decisions: np.ndarray
) -> None:
    """Score the same feature rows with the challenger and record how it compares."""
    challenger = store.get("challenger")
    if challenger is None or challenger.version == store_version(store, "champion"):
        # Right after a promotion both aliases point at one version; comparing it with
        # itself would report a perfect agreement that means nothing.
        return
    t0 = time.perf_counter()
    scores = challenger.predict_many(x)
    m.INFERENCE_LATENCY.labels(role="challenger").observe(time.perf_counter() - t0)
    for score, champion_score, champion_decision in zip(scores, champion_scores, champion_decisions, strict=True):
        decision = _record("challenger", float(score), challenger.threshold)
        m.SHADOW_COMPARISONS.inc()
        m.SHADOW_SCORE_DELTA.observe(abs(float(score) - float(champion_score)))
        if decision != bool(champion_decision):
            m.SHADOW_DISAGREEMENTS.labels(champion_decision="fraud" if champion_decision else "legit").inc()


def observe_event_age(ts: float) -> None:
    age = time.time() - ts
    if 0 <= age < 86_400:  # replays of historical event times would only add noise
        m.EVENT_AGE.observe(age)


def require_api_key(authorization: str | None = Header(default=None, include_in_schema=False)) -> None:
    """Optional bearer-token check on /score, enabled by setting SCORING_API_KEY.

    Production deployments usually authenticate at the ingress or service mesh (mTLS, OAuth 2.0);
    this covers deployments without one. Comparison is constant-time.
    """
    expected = os.getenv("SCORING_API_KEY")
    if not expected:
        return
    scheme, _, token = (authorization or "").partition(" ")
    if scheme.lower() != "bearer" or not secrets.compare_digest(token.encode(), expected.encode()):
        m.REQUESTS.labels(status="unauthorized").inc()
        raise HTTPException(401, "missing or invalid API key", headers={"WWW-Authenticate": "Bearer"})


async def watch_feature_age(features: FeatureStore, every: float) -> None:
    """Export how fresh the streaming features are. Runs for the life of the app."""
    while True:
        try:
            age = await features.feature_age()
            if age is not None:
                m.FEATURE_AGE.set(age)
        except Exception as exc:  # Redis down is reported by readiness and the error rate
            log.debug("feature age check failed: %s", exc)
        await asyncio.sleep(every)


class BodySizeLimit:
    """Reject request bodies over ``max_bytes`` with 413, before they are buffered and parsed.

    Checks the declared Content-Length and also counts the bytes actually received, so a
    chunked upload without a length cannot get around it. A full /score/batch of 1,000
    events is about 270 KB, well inside the 1 MB default.
    """

    def __init__(self, app, max_bytes: int) -> None:
        self.app, self.max_bytes = app, max_bytes

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        length = dict(scope["headers"]).get(b"content-length")
        if length is not None and length.isdigit() and int(length) > self.max_bytes:
            await self._reject(send)
            return
        received = 0
        too_large = False

        async def counting_receive():
            nonlocal received, too_large
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > self.max_bytes:
                    too_large = True  # stop reading; the app sees a disconnected client
                    return {"type": "http.disconnect"}
            return message

        started = replaced = False

        async def guarded_send(message) -> None:
            # Whatever the app answers to a truncated body, the client gets the 413 instead.
            nonlocal started, replaced
            if not too_large or started:
                started = started or message["type"] == "http.response.start"
                await send(message)
            elif not replaced:
                replaced = True
                await self._reject(send)

        try:
            await self.app(scope, counting_receive, guarded_send)
        except Exception:
            if not too_large:
                raise
        if too_large and not started and not replaced:  # the app gave up without answering
            await self._reject(send)

    @staticmethod
    async def _reject(send) -> None:
        body = b'{"detail":"request body too large"}'
        await send(
            {
                "type": "http.response.start",
                "status": 413,
                "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())],
            }
        )
        await send({"type": "http.response.body", "body": body})


def create_app(feature_store: FeatureStore | None = None, model_store: ModelStore | None = None) -> FastAPI:
    @asynccontextmanager
    async def lifespan(app: FastAPI):
        app.state.features = feature_store or FeatureStore.from_url(os.getenv("REDIS_URL", "redis://localhost:6379/0"))
        app.state.models = model_store or ModelStore(
            model_name=os.getenv("MODEL_NAME", "fraud-lgbm"),
            aliases={
                "champion": os.getenv("CHAMPION_ALIAS", "champion"),
                "challenger": os.getenv("CHALLENGER_ALIAS", "challenger"),
            },
            model_dir=os.getenv("MODEL_DIR"),
            refresh_seconds=float(os.getenv("MODEL_REFRESH_SECONDS", "30")),
        )
        app.state.models.start()
        watcher = asyncio.create_task(
            watch_feature_age(app.state.features, float(os.getenv("FEATURE_AGE_SECONDS", "10")))
        )
        yield
        watcher.cancel()
        app.state.models.stop()
        await app.state.features.close()

    app = FastAPI(title="Fraud scoring", version="1.0.0", lifespan=lifespan)
    app.add_middleware(BodySizeLimit, max_bytes=int(os.getenv("MAX_BODY_BYTES", str(1024 * 1024))))

    @app.post("/score", response_model=ScoreResponse, dependencies=[Depends(require_api_key)])
    async def score(
        tx: Transaction, request: Request, background: BackgroundTasks, explain: bool = False
    ) -> ScoreResponse:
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
            # Opt-in: TreeSHAP costs about a millisecond, versus microseconds for the score.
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

    @app.post("/score/batch", response_model=BatchResponse, dependencies=[Depends(require_api_key)])
    async def score_batch(batch: BatchRequest, request: Request, background: BackgroundTasks) -> BatchResponse:
        """Score up to 1,000 transactions in one call: one Redis round trip, one model call.

        For stream consumers: far fewer HTTP requests and a vectorised prediction. Results come
        back in request order. Explanations are not available here; use /score?explain=true.
        """
        t0 = time.perf_counter()
        models: ModelStore = request.app.state.models
        champion = models.get("champion")
        n = len(batch.transactions)
        if champion is None:
            m.REQUESTS.labels(status="no_model").inc(n)
            raise HTTPException(503, "champion model not loaded")
        events = [tx.model_dump() for tx in batch.transactions]
        try:
            buckets = await request.app.state.features.fetch_many(events)
        except Exception as exc:
            m.REQUESTS.labels(status="feature_error").inc(n)
            log.warning("feature fetch failed for a batch of %d: %s", n, exc)
            raise HTTPException(503, "feature store unavailable") from exc
        t1 = time.perf_counter()
        m.FEATURE_LATENCY.observe(t1 - t0)

        rows = [to_vector(online_features(e, b), champion.feature_names) for e, b in zip(events, buckets, strict=True)]
        x = np.vstack(rows)
        scores = champion.predict_many(x)
        m.INFERENCE_LATENCY.labels(role="champion").observe(time.perf_counter() - t1)
        decisions = np.array([_record("champion", float(s), champion.threshold) for s in scores])
        background.add_task(shadow_score, models, x, scores, decisions)

        m.REQUESTS.labels(status="ok").inc(n)
        m.BATCH_LATENCY.observe(time.perf_counter() - t0)
        for tx in batch.transactions:
            observe_event_age(tx.ts)
        return BatchResponse(
            results=[
                ScoreResponse(
                    tx_id=tx.tx_id,
                    score=float(s),
                    is_fraud=bool(d),
                    threshold=champion.threshold,
                    model_version=champion.version,
                )
                for tx, s, d in zip(batch.transactions, scores, decisions, strict=True)
            ]
        )

    @app.get("/healthz")
    async def healthz() -> dict:
        return {"status": "ok"}

    @app.get("/readyz")
    async def readyz(request: Request) -> dict:
        ready = request.app.state.models.get("champion") is not None and await request.app.state.features.ping()
        if not ready:
            raise HTTPException(503, "not ready")
        return {"status": "ready"}

    @app.get("/models")
    async def models_info(request: Request) -> dict:
        return request.app.state.models.info()

    @app.get("/metrics")
    async def prometheus_metrics() -> Response:
        if os.getenv("PROMETHEUS_MULTIPROC_DIR"):
            # Several uvicorn workers: aggregate their metric files.
            registry = CollectorRegistry()
            multiprocess.MultiProcessCollector(registry)
            return Response(generate_latest(registry), media_type=CONTENT_TYPE_LATEST)
        return Response(generate_latest(), media_type=CONTENT_TYPE_LATEST)

    return app


app = create_app()
