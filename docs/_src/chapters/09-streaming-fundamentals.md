---
title: Streaming Fundamentals
part: 2
subtitle: Event time, windows, watermarks, and what "exactly once" really means
minutes: 50
learn: explain the difference between batch and stream processing, and why fraud needs streams; distinguish event time from processing time, and see why events arrive out of order; use tumbling, sliding and session windows; understand watermarks, late data, state, and delivery guarantees, the vocabulary of Kafka and Spark
---

## Data that never ends

Most data you have met so far sits still: a CSV file, a database table, a DataFrame. You load it, compute, and you are done. That is **batch processing**.

Card payments do not sit still. They arrive forever, one after another, day and night. There is no "end of the file" to wait for. If you process them once a night in a batch, Priya's savings are gone by morning. So we need **stream processing**: computing on data continuously, as it arrives, with results that update within seconds.

This chapter is short on tools and long on ideas. The ideas are the same in Kafka, Spark, Flink, Databricks and every other streaming system, so they are worth learning once, properly. Most of the vocabulary comes from Google's 2015 "Dataflow Model" paper and Tyler Akidau's essays *Streaming 101* and *Streaming 102*, which later became the book *Streaming Systems*. They are listed at the end of the chapter.

## Batch versus streaming

| | Batch | Streaming |
|---|---|---|
| Input | a bounded dataset (a file, a table, yesterday's data) | an unbounded sequence of events |
| When results appear | after the whole job finishes | continuously, seconds after events arrive |
| Typical latency | minutes to hours | milliseconds to seconds |
| In this platform | training (`fraud.training.train` on one million rows) | features (Spark job), scoring (bridge and API) |

Batch is not obsolete. Training a model is naturally a batch job: you want all the history at once. The art of a platform like ours is making the batch world (training) and the streaming world (serving) compute *exactly the same features*. Chapter 14 is about that.

:::analogy A river and a reservoir
Batch data is a reservoir: a fixed amount of water you can measure all at once. Streaming data is a river: you can only measure what flows past, and you have to decide how to group it, "litres per minute", while it keeps flowing.
:::

## Events and the two clocks

A stream is made of **events**: small, immutable records that something happened at a particular time. Every event in our platform has a timestamp field, `ts`.

There are two clocks in every streaming system, and confusing them is the root of most streaming bugs:

- **Event time**: when the thing actually happened. A card was tapped at 14:03:07. That is `ts`.
- **Processing time**: when the system gets around to processing the event. Spark might see that tap at 14:03:09, or, if a phone was offline in a tunnel, at 14:09:52.

The gap between them is called **skew** or **lag**, and it is never zero and never constant. Networks have hiccups, producers batch messages, consumers restart. So events arrive **out of order** with respect to event time.

:::figure Event time versus processing time. Points above the diagonal arrived late.
<svg viewBox="0 0 520 300" width="520">
<g font-family="Inter, sans-serif" font-size="12" fill="#475569">
<line x1="60" y1="260" x2="490" y2="260" stroke="#94a3b8" stroke-width="2"/>
<line x1="60" y1="260" x2="60" y2="20" stroke="#94a3b8" stroke-width="2"/>
<text x="275" y="290" text-anchor="middle">event time (when it happened)</text>
<text x="20" y="140" text-anchor="middle" transform="rotate(-90 20 140)">processing time (when we saw it)</text>
<line x1="60" y1="260" x2="280" y2="40" stroke="#cbd5e1" stroke-dasharray="6 5"/>
<text x="285" y="36">ideal: no delay</text>
<g fill="#0d9488"><circle cx="100" cy="205" r="6"/><circle cx="140" cy="170" r="6"/><circle cx="190" cy="125" r="6"/><circle cx="240" cy="70" r="6"/><circle cx="320" cy="60" r="6"/><circle cx="380" cy="52" r="6"/></g>
<circle cx="150" cy="55" r="7" fill="#e11d48"/>
<text x="165" y="58" fill="#e11d48" font-weight="700">late: happened early, seen much later</text>
</g>
</svg>
:::

The platform makes a deliberate choice about this in the producer. In the default `wallclock` mode it **re-stamps** each replayed event with the current time, `rec["ts"] = time.time()`, so that a month of historical data can be replayed in real time without every account suddenly having a month of activity squashed into an hour. In `event` mode it keeps the dataset's original timestamps. Either way, Spark and the API only ever use `ts`, the event time, never their own clock.

## Windows: grouping an endless stream

You cannot "sum all payments" in a stream: the sum would never finish. Instead you sum within **windows**, finite slices of event time.

- **Tumbling windows** are fixed-size, non-overlapping, back-to-back: 14:00–14:01, 14:01–14:02, ... Every event belongs to exactly one window. Our Spark job uses tumbling windows of 60 seconds and 3,600 seconds as **buckets**.
- **Sliding (hopping) windows** have a size and a slide: "the last hour, updated every minute". Windows overlap, so an event belongs to several. Our *features* are sliding windows ("last 1 hour", "last 24 hours"), but we build them cheaply by adding up tumbling buckets at read time instead of maintaining 60 overlapping windows per account.
- **Session windows** group bursts of activity separated by gaps of inactivity: "a user's session ends after 30 minutes of silence". They have no fixed size. We do not use them, but fraud teams often do, for example to describe a login session.

The bucket trick is worth pausing on. A one-hour sliding window updated every second would mean 3,600 overlapping windows per account. Instead, Spark keeps sixty one-minute tumbling buckets per account, and the API adds up the ones it needs at the moment of scoring. Cheap to maintain, cheap to read, and precise to within one bucket. You will see the exact rule in Chapter 14.

## Watermarks: deciding when a window is done

Here is the hard question. Spark is counting payments in the 14:03 bucket. It is now 14:04:30 by event time. Can Spark consider the 14:03 bucket finished, or might a late event for 14:03 still arrive?

It can never know for sure. A **watermark** is the system's heuristic answer: "I believe I have now seen all events with event time earlier than *W*". Spark computes it as *the latest event time seen so far, minus an allowed delay*. Our job sets that delay:

```python file=src/fraud/streaming/feature_job.py
WATERMARK = os.getenv("WATERMARK", "10 minutes")
...
tx = tx.withColumn("event_time", F.col("ts").cast("timestamp")).withWatermark("event_time", WATERMARK)
```

With a 10-minute watermark, if the latest event Spark has seen is 14:30, it assumes nothing older than 14:20 will arrive. That has two consequences:

1. **Late events are dropped.** An event stamped 14:15 arriving after the watermark passed 14:20 is ignored for aggregation, because its window has been finalised.
2. **State can be cleaned up.** Spark can forget per-account totals for windows older than the watermark. Without a watermark, the state would grow forever and eventually crash the job.

The watermark is a trade-off between **completeness** (wait longer, include more late events) and **cost and latency** (keep less state, finalise sooner). Play with it below.

[[sim:windows]]

## State

A stream processor that counts must remember counts between events. That memory is called **state**. Our Spark job keeps state per (role, account, window bucket): a count and a sum. State is the expensive part of streaming:

- it must survive crashes, so Spark saves it to **checkpoints** on disk (`CHECKPOINT_DIR`),
- it can grow large, so it is stored in **RocksDB**, an embedded key-value store, instead of in memory (`RocksDBStateStoreProvider` in the Spark Dockerfile),
- and it must be cleaned up, which is what the watermark enables.

Redis is the platform's *external* state: Spark writes its results there so the API can read them. That separation, compute state inside Spark and serving state in Redis, is one of the main design decisions in the platform.

## Delivery guarantees

When something fails in the middle of processing, what happens to the event that was in flight? There are three possible promises:

| Guarantee | Meaning | Risk |
|---|---|---|
| At most once | each event is processed zero or one times | events can be lost |
| At least once | each event is processed one or more times | events can be processed twice |
| Exactly once | each event affects the result exactly once | hardest; needs cooperation from source, engine and sink |

True end-to-end "exactly once" is rare and expensive. The practical approach, used throughout this platform, is **at least once plus idempotent writes**. An operation is **idempotent** if doing it twice has the same effect as doing it once.

Look at how the Spark job writes to Redis:

```python file=src/fraud/streaming/redis_sink.py
pipe.hset(key, field, f"{int(cnt)}:{float(total):.2f}")
```

`HSET` *overwrites* the bucket with its full current value ("this bucket now holds 3 payments totalling 542.50"). If Spark crashes and replays a micro-batch, it writes the same value again, and Redis ends up in the same state. Compare with an `HINCRBY` ("add 1 to the count"): replaying it would double-count. Choosing "set the total" over "add to the total" is what makes the pipeline safe to retry. The docstring of `write_buckets` says exactly this.

:::key
In streaming, assume every step can happen twice. Design writes so that doing them twice is harmless.
:::

## Backpressure

What if events arrive faster than a stage can process them? Without a plan, queues grow until memory runs out. **Backpressure** is any mechanism that slows the producer or bounds the work in flight. Kafka provides natural backpressure: consumers pull at their own pace, and unread events simply wait in the log. The bridge adds explicit bounds: it pulls up to 500 events at a time and allows at most 64 concurrent HTTP requests (its semaphore, Chapter 6). The producer has a bounded buffer (`queue.buffering.max.messages`).

## Architectures: Lambda and Kappa

Two famous patterns for combining batch and streaming:

- **Lambda architecture**: run a batch pipeline (accurate, slow) and a streaming pipeline (fast, approximate) side by side, and merge results. Powerful, but you maintain the same logic twice.
- **Kappa architecture**: treat everything as a stream; to recompute history, replay the log from the start through the same streaming code.

Our platform is close to a pragmatic middle: training is batch, serving is streaming, but there is only **one feature definition** (`features.py`), with an offline and an online implementation that are tested to agree. That gives most of Lambda's flexibility without its double maintenance.

## Summary

- Streams are unbounded; stream processing computes continuously, batch processing computes once over bounded data.
- Event time is when something happened; processing time is when it was seen. Use event time, and expect disorder.
- Windows make infinite streams finite: tumbling, sliding, session. The platform builds sliding features from tumbling buckets.
- Watermarks decide when a window is complete; they trade completeness for latency and bounded state.
- State must be checkpointed and cleaned up. Prefer at-least-once delivery with idempotent writes.
- Backpressure keeps fast producers from drowning slow consumers.

## Read and watch

These two essays are the best introduction to streaming ever written. Read them after this chapter:

- Tyler Akidau, [The world beyond batch: Streaming 101](https://www.oreilly.com/radar/the-world-beyond-batch-streaming-101/) (O'Reilly Radar)
- Tyler Akidau, [The world beyond batch: Streaming 102](https://www.oreilly.com/radar/the-world-beyond-batch-streaming-102/) (O'Reilly Radar)

[[video:BTAGOHeZcDo|Understanding Watermark in Stream Processing in an Interactive Way|Timeplus|English|short]]
[[video:lQLwOBUKqi4|Handling Late Arriving Data in Spark Structured Streaming with Watermarks|Anirvan Decodes|English|medium]]

## Certification

Streaming concepts are examined in the Kafka and Spark certifications covered in the next two chapters: the [Confluent Certified Developer for Apache Kafka](https://www.confluent.io/certification/) and the [Databricks Certified Associate Developer for Apache Spark](https://www.databricks.com/learn/certification/apache-spark-developer-associate).

## Exercises

:::exercise Which clock?
A phone makes a payment at 09:00:00 while offline, reconnects, and the event reaches Spark at 09:07:30. With a 10-minute watermark, and the latest event time Spark has seen being 09:12:00, is the event counted in its 09:00 one-minute bucket? What if the watermark were 5 minutes?
???
With a 10-minute delay, the watermark is 09:12:00 − 10 min = 09:02:00. The event's time (09:00:00) is older than the watermark, and its window (09:00–09:01) has already been finalised, so the event is dropped as late. With a 5-minute delay (watermark 09:07:00) it is dropped too. For Spark to be guaranteed to count it, the delay would need to be at least 12 minutes, so that the watermark is no later than the event's own time. Notice that the arrival time (09:07:30) does not appear in the calculation: lateness is judged against the latest event time seen, not against the clock on the wall.
:::

:::exercise Idempotent or not?
Which of these Redis writes are idempotent: (a) `HSET f:orig:C1:m 2915760 "3:542.50"`, (b) `HINCRBY f:orig:C1:m:cnt 2915760 1`, (c) `EXPIRE f:orig:C1:m 3720`, (d) `LPUSH recent:C1 tx42`?
???
(a) yes: setting the same field to the same value twice leaves the same state. (b) no: each replay adds 1 again. (c) yes: setting the same TTL again gives the same expiry (relative to the time of the call, which is close enough here). (d) no: each replay pushes another copy onto the list.
:::

:::exercise Choose the window
For each question, choose tumbling, sliding or session: (a) "payments per calendar hour for a report", (b) "amount sent in the last 24 hours, at the moment of each payment", (c) "number of failed logins in one burst of activity".
???
(a) tumbling: each payment belongs to exactly one calendar hour. (b) sliding: the window moves with each payment's time; the platform builds it from tumbling buckets. (c) session: a burst is defined by gaps of inactivity, not by a fixed size.
:::

:::exercise Why not process time?
Suppose the API computed "payments in the last hour" using its own clock instead of the event's `ts`. Describe a situation in which this gives wrong features, and the consequence for the model.
???
After an outage, the bridge catches up on a backlog: events from the last 20 minutes are scored within seconds. With processing time, all of those events appear to have happened "just now", so velocity features spike for every account, and the model, which was trained on event-time features, sees a burst of apparently high-velocity behaviour and flags many legitimate payments. Using event time makes features independent of when the system happens to process them.
:::
