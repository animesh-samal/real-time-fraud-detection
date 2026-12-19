import json

import pandas as pd

from fraud import producer


class FakeProducer:
    instances = []

    def __init__(self, config):
        self.config = config
        self.sent = []
        FakeProducer.instances.append(self)

    def produce(self, topic, key, value, on_delivery=None):
        self.sent.append((topic, key, json.loads(value)))

    def poll(self, timeout):
        return 0

    def flush(self, timeout=None):
        return 0


def frame():
    return pd.DataFrame(
        {
            "tx_id": ["tx1", "tx2"],
            "ts": [1_735_689_600.0 + 10, 1_735_689_600.0 + 86_400 + 10],  # day 0 and day 1
            "type": ["TRANSFER", "PAYMENT"],
            "amount": [10.0, 20.0],
            "name_orig": ["C1", "C1"],
            "name_dest": ["C2", "M3"],
        }
    )


def test_event_mode_keeps_dataset_time(monkeypatch):
    monkeypatch.setattr(producer, "Producer", FakeProducer)
    producer.run(frame(), "kafka:9092", "transactions", rate=0, loop=False, wallclock=False)
    sent = FakeProducer.instances[-1].sent
    assert [s[2]["ts"] for s in sent] == frame()["ts"].tolist()
    assert [s[1] for s in sent] == ["C1", "C1"]  # keyed by payer: one account stays on one partition
    assert [s[2]["tx_id"] for s in sent] == ["tx1-0", "tx2-0"]


def test_wallclock_mode_restamps_and_scopes_accounts_per_day(monkeypatch):
    monkeypatch.setattr(producer, "Producer", FakeProducer)
    monkeypatch.setattr(producer.time, "time", lambda: 2_000_000_000.0)
    producer.run(frame(), "kafka:9092", "transactions", rate=0, loop=False, wallclock=True)
    sent = [s[2] for s in FakeProducer.instances[-1].sent]
    assert all(ev["ts"] == 2_000_000_000.0 for ev in sent)
    # The same payer on different simulated days becomes two accounts, so replaying a
    # month in minutes does not pile a month of history into one velocity window.
    assert sent[0]["name_orig"] != sent[1]["name_orig"]
    assert sent[0]["name_orig"].startswith("C1.0.")


def test_stop_ends_a_looping_replay_and_flushes(monkeypatch):
    import threading

    flushed = []

    class StoppingProducer(FakeProducer):
        def produce(self, topic, key, value, on_delivery=None):
            super().produce(topic, key, value, on_delivery)
            if len(self.sent) == 3:
                stop.set()  # what the SIGTERM handler does

        def flush(self, timeout=None):
            flushed.append(len(self.sent))
            return 0

    stop = threading.Event()
    monkeypatch.setattr(producer, "Producer", StoppingProducer)
    sent = producer.run(frame(), "kafka:9092", "transactions", rate=0, loop=True, wallclock=False, stop=stop)
    assert sent == 3  # loop=True would otherwise replay forever
    assert flushed == [3]
