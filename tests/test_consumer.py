import asyncio
import json

import httpx

from fraud.serving.consumer import decode, score_batch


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
