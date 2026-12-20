---
title: Apache Kafka and Redpanda
part: 2
subtitle: The log at the heart of the platform
minutes: 60
learn: explain what a distributed log is and why it decouples systems; use topics, partitions, offsets and keys, and predict which partition an event lands in; understand producers (acks, batching, compression) and consumer groups (assignment, commits, lag, rebalancing); read producer.py and consumer.py line by line and inspect the live platform with rpk
---

## The problem Kafka solves

In 2010, LinkedIn had a mess. Dozens of systems needed the same streams of data: page views, profile updates, connection events. Each pair of systems had its own custom pipeline. With *n* systems, that is up to *n²* point-to-point connections, each one fragile, each one a different format.

Jay Kreps, Neha Narkhede and Jun Rao built a different idea: a single, shared, durable **log** of events. Every system writes its events to the log once. Every system that needs them reads from the log, at its own pace. *n* writers and *m* readers need only *n + m* connections. They called it **Kafka**, after the writer Franz Kafka, because, as Kreps put it, it was a system optimised for writing. LinkedIn open-sourced it in 2011; it became a top-level Apache project in 2012, and the three founded Confluent in 2014 to build a company around it. Today Kafka is used by most large companies on earth.

:::figure Without a log: a tangle. With a log: a hub.
<svg viewBox="0 0 720 220" width="720">
<g font-family="Inter, sans-serif" font-size="11" font-weight="600">
<g stroke="#fca5a5" stroke-width="1.6">
<line x1="60" y1="40" x2="240" y2="60"/><line x1="60" y1="40" x2="240" y2="120"/><line x1="60" y1="40" x2="240" y2="180"/>
<line x1="60" y1="110" x2="240" y2="60"/><line x1="60" y1="110" x2="240" y2="120"/><line x1="60" y1="110" x2="240" y2="180"/>
<line x1="60" y1="180" x2="240" y2="60"/><line x1="60" y1="180" x2="240" y2="120"/><line x1="60" y1="180" x2="240" y2="180"/>
</g>
<g fill="#4f46e5"><rect x="20" y="28" width="80" height="24" rx="6"/><rect x="20" y="98" width="80" height="24" rx="6"/><rect x="20" y="168" width="80" height="24" rx="6"/></g>
<g fill="#fff"><text x="60" y="44" text-anchor="middle">producer</text><text x="60" y="114" text-anchor="middle">app</text><text x="60" y="184" text-anchor="middle">payments</text></g>
<g fill="#0284c7"><rect x="200" y="48" width="80" height="24" rx="6"/><rect x="200" y="108" width="80" height="24" rx="6"/><rect x="200" y="168" width="80" height="24" rx="6"/></g>
<g fill="#fff"><text x="240" y="64" text-anchor="middle">Spark</text><text x="240" y="124" text-anchor="middle">scorer</text><text x="240" y="184" text-anchor="middle">archive</text></g>
<g stroke="#5eead4" stroke-width="2"><line x1="500" y1="40" x2="580" y2="110"/><line x1="500" y1="110" x2="580" y2="110"/><line x1="500" y1="180" x2="580" y2="110"/><line x1="640" y1="110" x2="700" y2="50"/><line x1="640" y1="110" x2="700" y2="110"/><line x1="640" y1="110" x2="700" y2="170"/></g>
<g fill="#4f46e5"><rect x="420" y="28" width="80" height="24" rx="6"/><rect x="420" y="98" width="80" height="24" rx="6"/><rect x="420" y="168" width="80" height="24" rx="6"/></g>
<g fill="#fff"><text x="460" y="44" text-anchor="middle">producer</text><text x="460" y="114" text-anchor="middle">app</text><text x="460" y="184" text-anchor="middle">payments</text></g>
<rect x="575" y="85" width="70" height="50" rx="10" fill="#0d9488"/><text x="610" y="115" text-anchor="middle" fill="#fff" font-size="13">Kafka</text>
<g fill="#0284c7" font-size="10"><circle cx="700" cy="50" r="12"/><circle cx="700" cy="110" r="12"/><circle cx="700" cy="170" r="12"/></g>
<text x="150" y="214" text-anchor="middle" fill="#64748b" font-weight="400">n × m custom pipelines</text>
<text x="570" y="214" text-anchor="middle" fill="#64748b" font-weight="400">n + m connections to one log</text>
</g>
</svg>
:::

## What is a log?

Not a text file of error messages: in this sense, a **log** is an ordered, append-only sequence of records. New records are added at the end. Existing records are never changed. Each record has a position number, its **offset**: 0, 1, 2, 3...

That simple structure has remarkable properties:

- **Writes are fast**, because appending to the end of a file is the fastest thing a disk can do.
- **Readers are independent.** Each reader just remembers the offset it has reached. Spark can be at offset 1,000,000 while the bridge is at 999,950 and a new analytics job starts reading from offset 0. Nobody waits for anybody.
- **History is replayable.** Because records are not deleted when read, you can rewind and reprocess. That is how you recover from a bug: fix the code, reset the offset, replay.
- **Order is preserved**, within each partition (see below).

Records are kept for a configurable **retention** period (seven days by default in Kafka) or size, then old segments are deleted. Reading does not delete anything.

:::analogy A newspaper archive
Kafka is less like a mailbox (where reading a letter removes it) and more like a newspaper archive. The publisher adds a new edition every day. Any number of readers can read, each with their own bookmark. A new reader can start from today or from the first edition. Old editions are recycled after a while, but reading never removes them.
:::

## Topics, partitions and offsets

A **topic** is a named log for one kind of event. Our platform has two: `transactions` (raw payments) and `scores` (the API's decisions). They are created at startup by a one-shot container:

```yaml file=docker-compose.yml
topics:
  image: redpandadata/redpanda:v25.2.4
  entrypoint: ["sh", "-c"]
  command: ["rpk topic create transactions scores -p 6 -X brokers=redpanda:9092 || true"]
```

`-p 6` means each topic has **six partitions**. A topic is not one log; it is several logs, side by side. Partitions are Kafka's unit of **parallelism** and **scale**:

- Different partitions can live on different servers (brokers), so a topic can hold more data and take more writes than one machine.
- Each partition is read by at most one consumer in a group (below), so six partitions allow up to six consumers to share the work.

Offsets are **per partition**. "Offset 42" only means something together with a partition number. And **order is only guaranteed within a partition**: Kafka promises that if record A was written to partition 3 before record B, every reader of partition 3 sees A before B. Across partitions, there is no ordering promise at all.

## Keys decide partitions

So which partition does an event go to? The producer decides, using the event's **key**:

```python file=src/fraud/producer.py
producer.produce(topic, key=rec["name_orig"], value=json.dumps(rec), on_delivery=_on_delivery)
```

The key here is the sender's account id. The partitioner computes `hash(key) % number_of_partitions`. Same key, same hash, same partition, every time. So **all payments from one account land in the same partition, in order**. That is exactly what fraud detection wants: the four transfers out of Priya's account are processed in the order they happened. Events without a key are spread across partitions for balance.

:::deep Not every client hashes the same way
The Java Kafka client hashes keys with the murmur2 algorithm. The C library `librdkafka`, which Python's `confluent-kafka` wraps, defaults to a CRC32-based partitioner called `consistent_random`. So a Java producer and a Python producer can send the same key to *different* partitions of the same topic. If both languages write to one topic and per-key ordering matters, set `partitioner: murmur2_random` in the Python producer's configuration. This is the kind of detail that separates "it works on my laptop" from "it works in a mixed-language company".
:::

The simulation shows keys being hashed into partitions and a consumer group sharing the partitions. Add and remove consumers to see a **rebalance**; push more than six consumers to see idle ones.

[[sim:kafka]]

## Brokers, replication and Redpanda

A Kafka **cluster** is a group of servers called **brokers**. Each partition has one **leader** broker that handles its reads and writes, and usually two **follower** replicas on other brokers that copy it. If the leader dies, a follower that is fully caught up (part of the **in-sync replica set**, or ISR) takes over. With a replication factor of 3, you can lose a broker without losing data.

Our local stack runs a single broker with no replication, which is fine for a laptop and never fine for production.

We do not run Apache Kafka itself; we run **Redpanda**, a separate implementation of the Kafka protocol written in C++ (released in 2019 by the company now called Redpanda Data). It is a single binary with no Java Virtual Machine and no separate coordination service, starts in seconds and uses little memory. Every Kafka client, including `confluent-kafka` and Spark's Kafka connector, talks to it unchanged, because it speaks the same wire protocol. That is a valuable lesson in itself: **the protocol is the contract**, and implementations can be swapped.

:::note ZooKeeper and KRaft
Older Kafka versions needed a second system, Apache ZooKeeper, to store cluster metadata and elect leaders. Kafka replaced it with its own built-in consensus protocol, KRaft, and Kafka 4.0 (2025) removed ZooKeeper entirely. You will still see ZooKeeper in older tutorials and diagrams; for new clusters you can ignore it.
:::

## Producers: acks, batching and compression

Here is the producer's configuration:

```python file=src/fraud/producer.py
producer = Producer(
    {
        "bootstrap.servers": bootstrap,
        "linger.ms": 5,
        "compression.type": "lz4",
        "acks": "1",
        "queue.buffering.max.messages": 500_000,
    }
)
```

- **`bootstrap.servers`**: one or more brokers to contact first. The client asks them for the full cluster layout, then connects to the right leaders (recall the advertised-address puzzle in Chapter 3).
- **`linger.ms: 5`**: wait up to 5 ms to collect more messages into a **batch** before sending. Sending one network request per 100 messages instead of per message is dramatically more efficient. The cost: up to 5 ms of extra latency. A classic throughput-versus-latency trade-off.
- **`compression.type: lz4`**: compress each batch with LZ4, a very fast algorithm. JSON compresses well; less data on the network and disk.
- **`acks: 1`**: the producer considers a message delivered once the partition leader has written it. `acks=0` means "don't wait at all" (fastest, can lose data); `acks=all` means "wait until every in-sync replica has it" (safest). For a replay of synthetic data, `1` is a sensible middle. For real payments, use `all`.
- **`queue.buffering.max.messages`**: the size of the client's in-memory send buffer. If it fills up (the broker is slow), `produce` raises an error: a built-in form of backpressure.

`produce()` is **asynchronous**: it puts the message in the buffer and returns immediately. Delivery happens in the background, and the result is reported to a **callback**:

```python file=src/fraud/producer.py
def _on_delivery(err, _msg) -> None:
    if err is not None:
        ERRORS.inc()
        log.warning("delivery failed: %s", err)
```

Callbacks only fire when you call `producer.poll()`, which the loop does every 1,000 messages, and `producer.flush()` at the end of each pass waits for everything outstanding. The `_msg` parameter name starts with an underscore to say "required by the callback signature, deliberately unused".

:::python Pacing to a target rate
```python file=src/fraud/producer.py
if rate > 0:
    ahead = (i + 1) / rate - (time.perf_counter() - start)
    if ahead > 0:
        stop.wait(ahead)  # an interruptible sleep: SIGTERM ends it at once
```
After sending message `i`, the producer *should* be at time `(i + 1) / rate` seconds since `start`. If it is ahead of schedule, it sleeps the difference. `stop` is a `threading.Event`; `stop.wait(ahead)` sleeps like `time.sleep` but returns early when shutdown is signalled. This keeps a steady average rate without drifting, because it compares with the start time rather than sleeping a fixed amount after each message.
:::

## Consumers and consumer groups

Reading is the other half. The bridge is a Kafka **consumer**:

```python file=src/fraud/serving/consumer.py
consumer = Consumer(
    {
        "bootstrap.servers": a.bootstrap,
        "group.id": a.group,
        "auto.offset.reset": "latest",
        "enable.auto.commit": False,
    }
)
consumer.subscribe([a.topic])
...
msgs = await asyncio.to_thread(consumer.consume, 500, 0.5)
await process(msgs, consumer, producer, client, url, out_topic, sem, batch_size)
```

- **`group.id`**: consumers with the same group id form a **consumer group** and **share** the topic's partitions: each partition is assigned to exactly one member. Run two bridge processes with the same group id and they split the six partitions three and three. Run a second program with a *different* group id and it gets its own complete copy of the stream. That is how Spark and the bridge both read every transaction: they are in different groups.
- **Committed offsets**: the group periodically saves, in Kafka itself, the offset it has processed up to in each partition. After a restart, consumers resume from there. `enable.auto.commit: True` would commit automatically every few seconds; the bridge turns it off and commits itself (see below).
- **`auto.offset.reset: latest`**: if the group has no committed offset yet (first start), begin from the end of the log, that is, only new events. `earliest` would start from the beginning.
- **`consume(500, 0.5)`**: fetch up to 500 messages, waiting at most 0.5 seconds. Batching again.
- **Lag**: the difference between the newest offset in a partition and the group's committed offset. Lag is the single most important health metric of a streaming system: growing lag means consumers cannot keep up.

When a consumer joins or leaves a group (or crashes and stops sending heartbeats), the group **rebalances**: partitions are reassigned among the remaining members. During a rebalance, consumption pauses briefly.

:::warn Committing after the work: at-least-once
With auto-commit, offsets are committed on a timer, independently of whether your code finished processing. If the bridge crashed after the timer committed a batch but before its scores were published, those events would never be scored: they are lost. So the bridge disables auto-commit and commits each batch only after its results are handed to the producer and flushed:

```python file=src/fraud/serving/consumer.py
events = decode(msgs)
if batch_size > 1:
    results = await score_chunks(client, url, events, sem, batch_size)
else:
    results = await score_batch(client, url, events, sem)
for res in results:
    producer.produce(out_topic, key=res["tx_id"], value=json.dumps(res))
await asyncio.to_thread(producer.flush, 10)
await asyncio.to_thread(commit, consumer)
```

`score_chunks` sends the events to `/score/batch` in groups of 100, roughly ten times the throughput of one request per event. `commit` is a small wrapper around `consumer.commit(asynchronous=False)` that ignores the harmless "nothing to commit" error.

A crash now means the batch is consumed again after restart: **at-least-once** delivery. Scoring a payment twice is harmless (idempotent, Chapter 9), and readers of the `scores` topic deduplicate on `tx_id`. Two smaller safeguards sit next to it: transient scoring failures (5xx, timeouts) are retried with exponential backoff, and a message that is not valid transaction JSON is skipped and counted (`bridge_events_total{status="bad_message"}`) instead of crashing the loop. A single bad message that crashes a consumer on every restart is called a **poison pill**.

Shutdown is handled the same careful way. Kubernetes stops a pod by sending SIGTERM and, 30 seconds later, SIGKILL. The bridge turns SIGTERM into an `asyncio.Event` (`loop.add_signal_handler(signal.SIGTERM, stop.set)`); the loop finishes the batch in flight, commits it, flushes the producer and calls `consumer.close()`, which tells the group it is leaving so its partitions move to another member immediately rather than after a session timeout. The producer does the same with a `threading.Event`, and even its rate-limiting sleep is `stop.wait(...)`, so it wakes up the moment the signal arrives.
:::

## How Spark reads Kafka

Spark is a Kafka consumer too, but it manages offsets itself, in its **checkpoint**, rather than through consumer-group commits. That lets Spark tie offsets and state together atomically, which is how it achieves exactly-once *state* updates. Its options:

```python file=src/fraud/streaming/feature_job.py
spark.readStream.format("kafka")
    .option("kafka.bootstrap.servers", KAFKA_BOOTSTRAP)
    .option("subscribe", TOPIC)
    .option("startingOffsets", STARTING_OFFSETS)   # "latest" by default
    .option("failOnDataLoss", "false")
```

`failOnDataLoss=false` tells Spark not to stop if offsets it expected have disappeared (for example, deleted by retention while the job was down). For a feature pipeline it is better to skip ahead than to halt; for a financial ledger you would want the opposite.

## Inspecting the live platform with rpk

`rpk` is Redpanda's command-line tool. It works against Apache Kafka clusters too.

:::try Look inside the log
With the platform running:

```bash
docker compose exec redpanda rpk cluster info
docker compose exec redpanda rpk topic list
docker compose exec redpanda rpk topic describe transactions -p      # partitions and their offsets
docker compose exec redpanda rpk topic consume transactions -n 3     # read three raw events
docker compose exec redpanda rpk topic consume scores -n 3           # read three decisions
docker compose exec redpanda rpk group list
docker compose exec redpanda rpk group describe scorer-bridge        # assignment and LAG per partition
```

Now cause some lag. Stop the bridge with `docker compose stop bridge`, wait 30 seconds, and describe the group again: the lag grows by about 200 events per second (the producer's rate). Start it with `docker compose start bridge` and watch the lag drain. Finally, read one partition from the very beginning: `rpk topic consume transactions -p 0 -o start -n 5`. The log remembers.
:::

## Kafka in the wider world

Kafka is a whole ecosystem. You will hear about these, and Chapter 24 returns to them:

- **Kafka Connect**: ready-made connectors that move data between Kafka and databases, object stores and search engines without code.
- **Kafka Streams** and **ksqlDB**: stream processing libraries that run inside your own application, an alternative to Spark for simpler jobs.
- **Schema Registry** with **Avro** or **Protobuf**: enforce a schema for each topic instead of free-form JSON, so a producer cannot silently break consumers.
- Managed services: Confluent Cloud, Amazon MSK, Redpanda Cloud, Azure Event Hubs (Kafka-compatible).

## Summary

- Kafka is a distributed, append-only, replayable log. Producers append; consumers read at their own pace, each with its own offset.
- Topics are split into partitions for parallelism; order is guaranteed only within a partition. The key decides the partition, so keying by account keeps each account's events in order.
- Producers batch (`linger.ms`), compress, and choose durability with `acks`. `produce` is asynchronous with delivery callbacks.
- Consumer groups share partitions; committed offsets allow restarts; lag measures health; rebalances reassign partitions.
- Redpanda speaks the Kafka protocol, so every Kafka client works with it.

## Watch

[[video:uvb00oaa3k8|Kafka in 100 Seconds|Fireship|English|2 min]]
[[video:-DyWhcX3Dpc|Apache Kafka Fundamentals, 1. Introduction|Confluent|English|short series]]
[[video:jY02MB-sz8I|Apache Kafka Fundamentals, 4. How Kafka Works|Confluent|English|short]]
[[video:ei6fK9StzMM|Master Kafka in a Single Video (Kafka in Hindi)|Learn Code With Durgesh|Hindi|long]]
[[video:wB-B8HBaGFU|Kafka Tutorial for Microservices, Part 1, Introduction to Apache Kafka in Simple Words|Bits And Bytes|Hindi|medium]]

## Certification

[[cert:Confluent Certified Developer for Apache Kafka (CCDAK)|Confluent|https://www.confluent.io/certification/|The standard Kafka developer certification: producers, consumers, topics, partitions, delivery semantics, Kafka Streams basics.]]

Confluent's free courses at [developer.confluent.io](https://developer.confluent.io/) are excellent preparation, and its "Kafka 101" course follows almost exactly the order of this chapter.

## Exercises

:::exercise Where does it land?
The `transactions` topic has 6 partitions. Two payments from account `C42` and one from `C77` are produced. Which of these statements are guaranteed: (a) both `C42` payments go to the same partition; (b) `C42` and `C77` go to different partitions; (c) the bridge sees the first `C42` payment before the second; (d) the bridge sees the `C42` payments before the `C77` payment if they were produced first?
???
(a) guaranteed: same key, same partition (as long as the partition count does not change). (b) not guaranteed: two different keys can hash to the same partition. (c) guaranteed: order within a partition is preserved. (d) not guaranteed: if they are in different partitions, there is no ordering between them.
:::

:::exercise Changing the partition count
Why is it dangerous to increase a topic's partitions from 6 to 8 while the platform is running?
???
The partition for a key is `hash(key) % partitions`. Changing 6 to 8 sends most keys to a different partition from then on. Events for one account that were in flight in the old partition and new events in the new partition can now be read out of order by different consumers. Also, any state keyed by partition (in Kafka Streams, for example) is no longer aligned. Teams either choose enough partitions up front or migrate to a new topic.
:::

:::exercise Seven consumers
You run 7 bridge processes with `group.id=scorer-bridge` against the 6-partition `transactions` topic. What does the seventh do? How would you make all seven useful?
???
It sits idle: each partition goes to at most one consumer in a group, so one consumer gets no partitions (it remains a hot standby and takes over in a rebalance if another dies). To use seven consumers, the topic needs at least seven partitions. In practice you choose partition counts with headroom for future consumers (for example 12 or 24).
:::

:::exercise acks for real money
A bank replaces the synthetic producer with real card authorisations. Which producer settings would you change, and why?
???
At least: `acks=all` (wait for all in-sync replicas, so a broker failure cannot lose an acknowledged payment), `enable.idempotence=true` (the producer de-duplicates its own retries, so a network retry cannot write a payment twice), and a topic replication factor of 3 with `min.insync.replicas=2`. You would also keep `linger.ms` small, because authorisation latency matters, and use a schema (Avro or Protobuf with a schema registry) instead of free-form JSON.
:::

:::exercise Read the lag
`rpk group describe scorer-bridge` shows lag of 0, 0, 2, 1, 0, 15,000 across the six partitions. What is probably wrong, and what is probably not?
???
The consumers in general are keeping up (five partitions have tiny lag), so overall capacity is not the problem. One partition is far behind: either the consumer assigned to it is stuck or slow (check its logs, restart it), or that partition is **hot**, receiving far more events than the others because a few keys are extremely busy (for example one merchant with thousands of payments). Hot partitions are a classic consequence of keying; the fix is a better key or splitting hot keys.
:::
