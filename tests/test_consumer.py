import asyncio
import json

import httpx
import pytest

from fraud.serving.consumer import consume_loop, decode, process, score_batch, score_chunks


class Msg:
    def __init__(self, value, error=None, offset=0):
        self._value, self._error, self._offset = value, error, offset

    def value(self):
        return self._value

    def error(self):
        return self._error

    def offset(self):
        return self._offset


def test_decode_skips_errors_and_malformed_payloads():
    msgs = [
        Msg(json.dumps({"tx_id": "a"}).encode()),
        Msg(b"not json", offset=1),
        Msg(b"[1, 2]", offset=2),
        Msg(None, offset=3),
        Msg(b"{}", error="partition EOF", offset=4),
    ]
    assert decode(msgs) == [{"tx_id": "a"}]


def test_score_batch_keeps_successes_and_attaches_labels():
    def handler(request: httpx.Request) -> httpx.Response:
        ev = json.loads(request.content)
        if ev["tx_id"] == "bad":
            return httpx.Response(503)
        return httpx.Response(200, json={"tx_id": ev["tx_id"], "score": 0.9})

    async def go():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            events = [{"tx_id": "ok", "is_fraud": 1}, {"tx_id": "bad", "is_fraud": 0}]
            return await score_batch(client, "http://scoring/score", events, asyncio.Semaphore(4))

    assert asyncio.run(go()) == [{"tx_id": "ok", "score": 0.9, "label": 1}]


def test_transient_failures_are_retried():
    calls = {"n": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        if calls["n"] == 1:
            return httpx.Response(503)
        return httpx.Response(200, json={"tx_id": "t", "score": 0.1})

    async def go():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await score_batch(client, "http://s/score", [{"tx_id": "t"}], asyncio.Semaphore(1), backoff=0)

    assert asyncio.run(go()) == [{"tx_id": "t", "score": 0.1, "label": None}]
    assert calls["n"] == 2


def test_client_errors_are_not_retried():
    calls = {"n": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        return httpx.Response(422)

    async def go():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await score_batch(client, "http://s/score", [{"tx_id": "t"}], asyncio.Semaphore(1), backoff=0)

    assert asyncio.run(go()) == [] and calls["n"] == 1


class FakeProducer:
    def __init__(self, log):
        self.log = log

    def produce(self, topic, key, value):
        self.log.append(("produce", key))

    def flush(self, timeout):
        self.log.append(("flush",))


class FakeConsumer:
    def __init__(self, log):
        self.log = log

    def commit(self, asynchronous):
        self.log.append(("commit", asynchronous))


def test_offsets_committed_after_results_are_flushed():
    log = []

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"tx_id": json.loads(request.content)["tx_id"], "score": 0.5})

    async def go():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            msgs = [Msg(json.dumps({"tx_id": "a"}).encode()), Msg(b"junk", offset=1)]
            return await process(
                msgs, FakeConsumer(log), FakeProducer(log), client, "http://s/score", "scores", asyncio.Semaphore(2)
            )

    assert asyncio.run(go()) == 1
    assert log == [("produce", "a"), ("flush",), ("commit", False)]


def test_empty_poll_commits_nothing():
    log = []
    assert asyncio.run(process([], FakeConsumer(log), FakeProducer(log), None, "", "scores", None)) == 0
    assert log == []


def test_outcomes_build_a_confusion_matrix_per_model_version():
    from prometheus_client import REGISTRY

    from fraud.serving.consumer import record_outcome

    def count(decision, label):
        v = REGISTRY.get_sample_value(
            "bridge_outcomes_total", {"model_version": "v9", "decision": decision, "label": label}
        )
        return v or 0.0

    before = {(d, lab): count(d, lab) for d in ("fraud", "legit") for lab in ("fraud", "legit")}
    record_outcome({"is_fraud": True, "model_version": "v9"}, 1)  # true positive
    record_outcome({"is_fraud": True, "model_version": "v9"}, 0)  # false positive
    record_outcome({"is_fraud": False, "model_version": "v9"}, 1)  # false negative
    record_outcome({"is_fraud": False, "model_version": "v9"}, None)  # live traffic: no label, not counted
    after = {k: count(*k) for k in before}
    delta = {k: after[k] - before[k] for k in before}
    assert delta == {("fraud", "fraud"): 1, ("fraud", "legit"): 1, ("legit", "fraud"): 1, ("legit", "legit"): 0}


def test_consume_loop_finishes_the_batch_in_flight_then_stops():
    log = []
    stop = asyncio.Event()

    class OneBatchConsumer(FakeConsumer):
        def consume(self, n, timeout):
            stop.set()  # SIGTERM arrives while this batch is being fetched
            return [Msg(json.dumps({"tx_id": "a"}).encode())]

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"tx_id": "a", "score": 0.5})

    async def go():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await consume_loop(
                OneBatchConsumer(log), FakeProducer(log), client, "http://s/score", "scores", asyncio.Semaphore(1), stop
            )

    assert asyncio.run(go()) == 1
    assert log == [("produce", "a"), ("flush",), ("commit", False)]  # scored, published and committed


def test_unexpected_response_is_skipped_not_fatal():
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text="<html>proxy error</html>")

    async def go():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await score_batch(client, "http://s/score", [{"tx_id": "t"}], asyncio.Semaphore(1))

    assert asyncio.run(go()) == []


def test_unusable_label_is_ignored():
    from fraud.serving.consumer import record_outcome

    record_outcome({"is_fraud": True, "model_version": "v9"}, "yes")  # must not raise


def test_commit_with_nothing_new_is_not_an_error():
    from confluent_kafka import KafkaError, KafkaException

    from fraud.serving.consumer import commit

    class NothingToCommit:
        def commit(self, asynchronous):
            raise KafkaException(KafkaError(KafkaError._NO_OFFSET))

    class Broken:
        def commit(self, asynchronous):
            raise KafkaException(KafkaError(KafkaError._TRANSPORT))

    commit(NothingToCommit())
    with pytest.raises(KafkaException):
        commit(Broken())


def fake_api(calls, batch_status=None):
    """Mock scoring API: /score/batch and /score; events with type WIRE are invalid."""

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        calls.append(request.url.path)
        if request.url.path.endswith("/batch"):
            if batch_status:
                status = batch_status.pop(0)
                if status != 200:
                    return httpx.Response(status)
            if any(t.get("type") == "WIRE" for t in body["transactions"]):
                return httpx.Response(422)
            return httpx.Response(
                200, json={"results": [{"tx_id": t["tx_id"], "score": 0.1} for t in body["transactions"]]}
            )
        if body.get("type") == "WIRE":
            return httpx.Response(422)
        return httpx.Response(200, json={"tx_id": body["tx_id"], "score": 0.1})

    return handler


def run_chunks(handler, events, batch_size):
    async def go():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await score_chunks(client, "http://s/score", events, asyncio.Semaphore(4), batch_size, backoff=0)

    return asyncio.run(go())


def test_chunks_use_the_batch_endpoint_and_keep_labels():
    calls = []
    events = [{"tx_id": f"t{i}", "is_fraud": i % 2} for i in range(5)]
    results = run_chunks(fake_api(calls), events, batch_size=2)
    assert [r["tx_id"] for r in results] == ["t0", "t1", "t2", "t3", "t4"]
    assert [r["label"] for r in results] == [0, 1, 0, 1, 0]
    assert calls == ["/score/batch"] * 3


def test_invalid_event_only_costs_itself():
    calls = []
    events = [{"tx_id": "a"}, {"tx_id": "bad", "type": "WIRE"}, {"tx_id": "c"}]
    results = run_chunks(fake_api(calls), events, batch_size=3)
    assert [r["tx_id"] for r in results] == ["a", "c"]
    assert calls == ["/score/batch", "/score", "/score", "/score"]


def test_batch_retries_transient_errors():
    calls = []
    results = run_chunks(fake_api(calls, batch_status=[503]), [{"tx_id": "a"}], batch_size=10)
    assert [r["tx_id"] for r in results] == ["a"]
    assert calls == ["/score/batch", "/score/batch"]


def test_short_batch_response_falls_back_without_double_counting():
    from prometheus_client import REGISTRY

    def handler(request):
        body = json.loads(request.content)
        result = {"score": 0.9, "is_fraud": True, "threshold": 0.5, "model_version": "v-short"}
        if request.url.path == "/score/batch":  # one result for two events: malformed
            return httpx.Response(200, json={"results": [{**result, "tx_id": body["transactions"][0]["tx_id"]}]})
        return httpx.Response(200, json={**result, "tx_id": body["tx_id"]})

    def fraud_fraud():
        labels = {"model_version": "v-short", "decision": "fraud", "label": "fraud"}
        return REGISTRY.get_sample_value("bridge_outcomes_total", labels) or 0.0

    before = fraud_fraud()
    results = run_chunks(handler, [{"tx_id": "a", "is_fraud": 1}, {"tx_id": "b", "is_fraud": 1}], batch_size=2)
    assert [r["tx_id"] for r in results] == ["a", "b"]
    assert fraud_fraud() - before == 2
