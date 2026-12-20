---
title: Apache Spark and Structured Streaming
part: 2
subtitle: Distributed computing, and treating a stream as a table that never stops growing
minutes: 65
learn: explain how Spark splits work across a driver and executors, and why lazy evaluation matters; use DataFrames and the functions module (`F.col`, `F.window`, `F.from_json`); understand the Structured Streaming model: micro-batches, triggers, output modes, checkpoints and state; read feature_job.py line by line and watch it run in the Spark UI; know what Databricks is and how to try it for free
---

## Why Spark exists

Around 2004, Google described **MapReduce**: a way to process enormous datasets by splitting the work across thousands of cheap machines. The open-source version, Hadoop, made "big data" possible for everyone. It also made it slow: every step wrote its intermediate results to disk, and machine learning algorithms, which loop over the same data many times, paid that price on every loop.

In 2009, Matei Zaharia, a PhD student at UC Berkeley's AMPLab, started **Spark** to fix that: keep intermediate data in memory where possible, and give programmers a much richer set of operations than "map" and "reduce". Spark was open-sourced in 2010, became a top-level Apache project in 2014, and its creators founded **Databricks** in 2013. Spark 2.0 (2016) introduced **Structured Streaming**, the API our platform uses. Spark 4.0 arrived in 2025; our image uses 4.0.1.

Today Spark is the default engine for large-scale data engineering, in Python (PySpark), Scala, Java, SQL and R.

## The architecture: driver, executors, tasks

A Spark application has one **driver** and many **executors**.

- The **driver** runs your program. It turns your DataFrame code into a plan, splits the plan into **stages** and **tasks**, and hands tasks to executors.
- **Executors** are worker processes, usually on many machines. Each runs tasks on its share of the data and keeps data in memory between steps.
- A **cluster manager** (Kubernetes, YARN, Spark's own standalone mode) starts executors on machines.

Data is split into **partitions** (yes, the same word as Kafka; a Kafka partition usually becomes a Spark partition when read). One task processes one partition. More partitions means more parallelism, up to the number of CPU cores available.

:::figure A Spark application: one driver plans, executors do the work in parallel
<svg viewBox="0 0 720 240" width="720">
<g font-family="Inter, sans-serif">
<rect x="270" y="14" width="180" height="62" rx="12" fill="#0284c7"/>
<text x="360" y="40" text-anchor="middle" fill="#fff" font-weight="700" font-size="15">Driver</text>
<text x="360" y="60" text-anchor="middle" fill="#e0f2fe" font-size="11">your program, the plan, the scheduler</text>
<g stroke="#94a3b8" stroke-width="2"><line x1="300" y1="76" x2="130" y2="130"/><line x1="360" y1="76" x2="360" y2="130"/><line x1="420" y1="76" x2="590" y2="130"/></g>
<g>
<rect x="40" y="130" width="180" height="90" rx="12" fill="#e0f2fe" stroke="#0284c7"/>
<rect x="270" y="130" width="180" height="90" rx="12" fill="#e0f2fe" stroke="#0284c7"/>
<rect x="500" y="130" width="180" height="90" rx="12" fill="#e0f2fe" stroke="#0284c7"/>
</g>
<g font-size="13" font-weight="700" fill="#075985" text-anchor="middle"><text x="130" y="152">Executor 1</text><text x="360" y="152">Executor 2</text><text x="590" y="152">Executor 3</text></g>
<g fill="#0d9488">
<rect x="58" y="164" width="40" height="40" rx="6"/><rect x="108" y="164" width="40" height="40" rx="6"/><rect x="158" y="164" width="40" height="40" rx="6"/>
<rect x="288" y="164" width="40" height="40" rx="6"/><rect x="338" y="164" width="40" height="40" rx="6"/><rect x="388" y="164" width="40" height="40" rx="6"/>
<rect x="518" y="164" width="40" height="40" rx="6"/><rect x="568" y="164" width="40" height="40" rx="6"/>
</g>
<g font-size="10" fill="#fff" text-anchor="middle"><text x="78" y="188">task</text><text x="128" y="188">task</text><text x="178" y="188">task</text><text x="308" y="188">task</text><text x="358" y="188">task</text><text x="408" y="188">task</text><text x="538" y="188">task</text><text x="588" y="188">task</text></g>
<text x="360" y="236" text-anchor="middle" font-size="12" fill="#475569">one task per partition; executors keep data in memory between steps</text>
</g>
</svg>
:::

Our platform runs Spark in **local mode**: `--master local[*]` in the Dockerfile means "driver and executors in one process, using every CPU core of this container". Same code, same API; just no cluster. That is how you develop and test Spark jobs everywhere, and on Kubernetes or Databricks the same job scales out by changing configuration, not code.

## DataFrames and lazy evaluation

You program Spark mostly with **DataFrames**: distributed tables with named, typed columns, deliberately similar to pandas. But there is a crucial difference: Spark is **lazy**.

```python
df = spark.read.parquet("data/transactions.parquet")      # nothing is read yet
big = df.filter(F.col("amount") > 100_000)                 # nothing computed yet
by_type = big.groupBy("type").count()                      # still nothing
by_type.show()                                             # NOW Spark plans and runs everything
```

Operations like `filter`, `select`, `groupBy`, `withColumn` are **transformations**: they only describe a new DataFrame. Operations like `show`, `count`, `collect`, `write` are **actions**: they trigger the computation. Between the two, Spark's optimiser (called **Catalyst**) rewrites your whole plan: it pushes filters down so less data is read, prunes unused columns, chooses join strategies, and fuses steps together. Writing "naive but clear" code and letting the optimiser make it fast is the Spark way. `df.explain()` prints the plan it chose.

**Shuffles** are the expensive part. Operations like `groupBy` and `join` need all rows with the same key on the same executor, so data moves across the network between stages. The number of partitions after a shuffle is set by `spark.sql.shuffle.partitions`, which defaults to 200. Our job sets it to 4:

```python file=src/fraud/streaming/feature_job.py
spark.conf.set("spark.sql.shuffle.partitions", os.getenv("SHUFFLE_PARTITIONS", "4"))
```

On a small local container, 200 tiny tasks per micro-batch would spend more time scheduling than computing. Matching shuffle partitions to available cores is one of the first tuning steps in any Spark job.

:::python The F alias
`from pyspark.sql import functions as F` imports Spark's library of column functions under the short name `F`, a near-universal convention. `F.col("amount")` refers to a column; `F.lit("orig")` makes a constant column; `F.sum`, `F.count`, `F.window`, `F.from_json` are functions you apply to columns. These are *expressions*, not Python computations: `F.col("amount") > 100` builds a description of a comparison that Spark will evaluate later, on the executors, possibly in compiled code.
:::

## The Structured Streaming model

Structured Streaming's big idea is beautifully simple: **treat a stream as a table that keeps getting new rows**. You write an ordinary DataFrame query against that "unbounded table", and Spark figures out how to keep the result up to date incrementally as rows arrive.

Under the hood, by default, it runs as a series of **micro-batches**. Every **trigger** interval, Spark:

1. asks Kafka for the new offsets since the last batch,
2. runs your query on just those new rows, combining them with **state** remembered from earlier batches,
3. writes the changed results to the **sink**,
4. records the offsets and state in the **checkpoint**, so it can resume exactly here after a crash.

The simulation shows this cycle for our job, including the three **output modes**.

[[sim:microbatch]]

| Output mode | What each micro-batch writes | Works with |
|---|---|---|
| **append** | only rows that are final and will never change (for aggregations: windows the watermark has passed) | most queries; aggregations need a watermark |
| **update** | only rows that changed in this batch | aggregations; our choice |
| **complete** | the entire result table, every time | small aggregations only; it grows forever |

We use **update**: each micro-batch sends Redis only the buckets that received new events, with their full current totals. Append would delay features until the watermark passed (ten minutes!); complete would rewrite every bucket of every account every five seconds.

## Reading the feature job

Now the whole job, piece by piece.

### The schema

```python file=src/fraud/streaming/feature_job.py
SCHEMA = T.StructType(
    [
        T.StructField("tx_id", T.StringType()),
        T.StructField("ts", T.DoubleType()),
        T.StructField("type", T.StringType()),
        T.StructField("amount", T.DoubleType()),
        T.StructField("name_orig", T.StringType()),
        T.StructField("name_dest", T.StringType()),
    ]
)
```

Kafka messages are just bytes. Spark needs to know their structure to turn JSON into typed columns. The schema lists only the six fields the job needs; anything else in the JSON (balances, the fraud label) is ignored, which is cheaper.

### Reading and parsing

```python file=src/fraud/streaming/feature_job.py
raw = (
    spark.readStream.format("kafka")
    .option("kafka.bootstrap.servers", KAFKA_BOOTSTRAP)
    .option("subscribe", TOPIC)
    .option("startingOffsets", STARTING_OFFSETS)
    .option("failOnDataLoss", "false")
    .load()
)
return parse_transactions(raw)

def parse_transactions(raw: DataFrame) -> DataFrame:
    tx = raw.select(F.from_json(F.col("value").cast("string"), SCHEMA).alias("t")).select("t.*")
    tx = tx.where(
        F.col("ts").isNotNull()
        & F.col("amount").isNotNull()
        & F.col("name_orig").isNotNull()
        & F.col("name_dest").isNotNull()
    )
    tx = tx.withColumn("event_time", F.col("ts").cast("timestamp")).withWatermark("event_time", WATERMARK)
```

- `readStream` (not `read`) makes an unbounded, streaming DataFrame. The Kafka source gives columns `key`, `value`, `topic`, `partition`, `offset`, `timestamp`.
- `F.col("value").cast("string")` turns bytes into text; `F.from_json(..., SCHEMA)` parses it into a struct column; `.alias("t")` names it; `select("t.*")` expands the struct's fields into top-level columns.
- `from_json` never raises on bad input: a message that is not valid JSON, or lacks a field, becomes a row of nulls. The `where` drops those rows. Without it, one malformed message would reach the Redis writer with a null account, fail the whole micro-batch, and stop the query on every restart: a **poison pill** (Chapter 10). `&` combines column conditions; Python's `and` does not work on Spark columns.
- Parsing lives in its own function that takes *any* DataFrame with a `value` column, streaming or not. That is what makes it testable (below).
- `F.col("ts").cast("timestamp")` converts epoch seconds into a proper timestamp column, which windows need.
- `withWatermark("event_time", "10 minutes")`: the watermark from Chapter 9.

:::python Method chaining with parentheses
The whole `spark.readStream.format(...).option(...).load()` expression is wrapped in parentheses so it can span many lines, one method per line. Each method returns a new object, so you can keep calling methods on the result. This **fluent** style is common in Spark, pandas and many query builders.
:::

### One event, two roles

```python file=src/fraud/streaming/feature_job.py
orig = tx.select(F.lit("orig").alias("role"), F.col("name_orig").alias("account"), "amount", "event_time")
dest = tx.select(F.lit("dest").alias("role"), F.col("name_dest").alias("account"), "amount", "event_time")
return orig.unionByName(dest)
```

Each payment involves two accounts: the sender (`orig`) and the receiver (`dest`). Both deserve features ("how much has this sender sent?" and "how much has this receiver received?"). So each payment becomes two rows, one per role, with a common shape, and `unionByName` stacks them. Mule accounts reveal themselves as receivers: a burst of incoming transfers from unrelated senders.

### Bucketing

```python file=src/fraud/streaming/feature_job.py
def bucket_aggregates(events: DataFrame, bucket_seconds: int) -> DataFrame:
    return (
        events.groupBy("role", "account", F.window("event_time", f"{bucket_seconds} seconds"))
        .agg(F.count("*").alias("cnt"), F.sum("amount").alias("total"))
        .select(
            "role",
            "account",
            (F.col("window.start").cast("long") / bucket_seconds).cast("long").alias("bucket"),
            "cnt",
            "total",
        )
    )
```

`F.window("event_time", "60 seconds")` assigns each row to a **tumbling window** and produces a struct column `window` with `start` and `end`. Grouping by role, account and window, then counting and summing, gives one row per bucket. Finally the window's start time is turned into a **bucket number**: epoch seconds divided by the bucket size. A payment at 14:03:27 falls in the bucket that starts at 14:03:00, whose number is `floor(epoch / 60)`. That is exactly how `features.py` numbers buckets, which is how the API will find them.

### Two queries, one source

```python file=src/fraud/streaming/feature_job.py
events = read_transactions(spark)
for w in WINDOWS:
    (
        bucket_aggregates(events, w.bucket_seconds)
        .writeStream.queryName(f"buckets_{w.granularity}")
        .outputMode("update")
        .foreachBatch(make_sink(w.granularity))
        .option("checkpointLocation", f"{CHECKPOINT_DIR}/{w.granularity}")
        .trigger(processingTime=TRIGGER)
        .start()
    )
spark.streams.awaitAnyTermination()
```

The loop starts two streaming queries from the same source: one with 60-second buckets (`granularity "m"`, read by the 1-hour feature) and one with 3,600-second buckets (`"h"`, read by the 24-hour feature). The window definitions come from `WINDOWS` in `features.py`: one source of truth.

- `writeStream...start()` starts a query running in the background and returns immediately. `awaitAnyTermination()` keeps the program alive until a query stops or fails.
- `queryName` gives the query a name you will see in the Spark UI.
- `trigger(processingTime="5 seconds")` runs a micro-batch every five seconds.
- `checkpointLocation`: each query needs its own checkpoint directory, where Spark stores offsets and state. Delete it and the query forgets everything and starts fresh.
- `foreachBatch(fn)` hands each micro-batch's output to your own function as an ordinary (non-streaming) DataFrame. It is the escape hatch for sinks Spark does not support natively, like Redis.

### Writing to Redis from executors

```python file=src/fraud/streaming/feature_job.py
def write_batch(batch: DataFrame, _batch_id: int) -> None:
    batch.foreachPartition(write_partition)
```

`foreachPartition` runs `write_partition` on the executors, once per partition, with an iterator over that partition's rows. Each call opens its own Redis connection, writes its rows in pipelined batches (Chapter 12), and closes it. The data never travels back to the driver. That is the right pattern for writing to external systems: work where the data is, and open one connection per partition rather than one per row (too many) or one on the driver (a bottleneck).

:::warn The classic mistake: collect()
A beginner's version of this function would be `for row in batch.collect(): redis.hset(...)`. `collect()` pulls every row to the driver, through one machine, through one connection. It works in testing and falls over in production. Rule of thumb: never `collect()` anything you would not happily print.
:::

### State in RocksDB

The Spark Dockerfile sets one more option:

```text file=docker/spark.Dockerfile
--conf spark.sql.streaming.stateStore.providerClass=org.apache.spark.sql.execution.streaming.state.RocksDBStateStoreProvider
```

Streaming aggregations keep state per group (here, per role, account and bucket until the watermark passes). The default state store keeps it in the JVM's memory, which causes long garbage-collection pauses when state is large. **RocksDB** stores state in an embedded on-disk key-value database instead, with only hot data in memory. For jobs with millions of keys, like one per account, it is the recommended choice.

### Packaging the Kafka connector

Spark does not include its Kafka connector by default. Normally you pass `--packages org.apache.spark:spark-sql-kafka-0-10_2.13:4.0.1` to `spark-submit`, which downloads the jars at startup. The Dockerfile instead downloads them once, at image build time, and copies them into Spark's jar folder, so containers start without network access and always with the same versions. "Resolve dependencies at build time, not run time" is a good general rule for containers.

## Testing a streaming job without Kafka

Most DataFrame code does not care whether its input is streaming. `tests/test_spark_job.py` exploits that: it builds an ordinary batch DataFrame of JSON `value`s from synthetic transactions, adds two malformed messages, and runs the job's own `parse_transactions` and `bucket_aggregates` on it. It writes the resulting buckets through the real Redis writer into an in-memory Redis, reads 300 transactions' features back through the scoring service's `FeatureStore`, and checks that every one of the 21 features equals what `offline_features` computed for training.

That closes the loop that Chapter 14's skew test leaves open. Chapter 14 proves the online *folding* of buckets matches training; this test proves the *Spark aggregation* that produces those buckets does too. It needs Java and pyspark, so the main test job skips it and CI runs it in a dedicated `spark` job (Chapter 23).

## Watching it run: the Spark UI

:::try Explore the live job
Open [localhost:4040](http://localhost:4040) while the platform runs.

1. Click **Structured Streaming**. You will see two queries, `buckets_m` and `buckets_h`. Click one.
2. Look at **Input Rate** and **Process Rate** (rows per second). If process rate stays below input rate, the job is falling behind.
3. Look at **Batch Duration**. It must stay well below the 5-second trigger, or batches queue up.
4. Look at **Aggregated Number Of Total State Rows**: how many buckets Spark is holding. It rises, then levels off as the watermark lets old buckets go.
5. In the **Jobs** and **Stages** tabs, find the shuffle that `groupBy` causes.

Then look at the outputs in Redis: `docker compose exec redis redis-cli --scan --pattern 'f:orig:*:m' | head -3`, and read one with `HGETALL <key>`. Each field is a bucket number, each value `count:total`. Chapter 12 explains the format.

Finally, see fault tolerance: `docker compose restart spark-features`, wait a minute, and check the UI again. The batch numbers continue from where they stopped, because the checkpoint remembered the offsets and state.
:::

## Databricks: Spark as a service

You will hear "Databricks" in almost every data engineering job description, so it deserves a proper introduction even though this platform runs plain open-source Spark.

**What it is.** Databricks is a commercial cloud platform, from the company founded by Spark's creators, that runs Spark (and much more) for you on AWS, Azure or Google Cloud. Instead of building Docker images and clusters, you open a web page, write code in **notebooks**, and Databricks manages the compute. It adds **Delta Lake** (reliable tables on top of Parquet files, with transactions and time travel), **Unity Catalog** (governance: who can see which table), **Workflows** (scheduling jobs), built-in **MLflow** (Chapter 16), and SQL dashboards. Their marketing word for the combination is the "lakehouse".

**How our job would look there.** Almost identical. In a Databricks notebook, `spark` already exists, so you skip `SparkSession.builder`. You would read from Kafka the same way, and instead of `foreachBatch` into Redis you might write the buckets to a Delta table with `.writeStream.format("delta").toTable("fraud.buckets_m")` and serve features from Databricks' online feature store. The concepts in this chapter transfer one-to-one.

**How to try it for free.** Databricks offers a **Free Edition**, a free, quota-limited workspace for learning (it replaced the older Community Edition in 2025):

1. Go to the [Databricks Free Edition sign-up page](https://docs.databricks.com/aws/en/getting-started/free-edition) and create an account with your email.
2. In the workspace, click **New → Notebook**, choose Python, and run `spark.range(10).show()`. Compute is serverless, so there is no cluster to create.
3. Upload a small CSV (for example 20,000 rows from `python -m fraud.paysim --rows 20000 --out data/small.csv`) via **Catalog → Add data**, and rewrite the exploration from Chapter 8 in PySpark: `df.groupBy("type").agg(F.avg("amount"))`.
4. Try a streaming query on a folder of files with `spark.readStream`, then look at the streaming dashboard under the cell.

[[video:761SQ9Hxbic|Databricks Tutorial: Free Edition with an End-to-End Data and AI Project|codebasics|English|long]]
[[video:trJTgk8miw4|Learn Databricks for FREE (Step-by-Step Guide)|Data with Baraa|English|medium]]

## Summary

- Spark distributes work: a driver plans, executors run one task per partition, keeping data in memory.
- DataFrame operations are lazy transformations until an action runs; the Catalyst optimiser rewrites the plan. Shuffles are the expensive step; tune `spark.sql.shuffle.partitions`.
- Structured Streaming treats a stream as an unbounded table and updates results in micro-batches on a trigger, with state and offsets saved in checkpoints.
- Output modes: append (final rows), update (changed rows, our choice), complete (everything).
- `foreachBatch` plus `foreachPartition` writes to any external system from the executors. Never `collect()` big data.
- RocksDB holds large streaming state; the Kafka connector is baked into the image at build time.
- Databricks is managed Spark plus Delta Lake, Unity Catalog and MLflow; its Free Edition is the easiest place to practise.

## Watch

[[video:IELMSD2kdmk|Apache Spark in 100 Seconds|Fireship|English|2 min]]
[[video:SN8YmlSDVuE|Structured Streaming, Apache Spark Tutorial for Beginners|LimeGuru|English|medium]]
[[video:EB8lfdxpirM|PySpark Tutorial for Beginners|coder2j|English|long]]
[[video:7I4YZwaJgPs|PySpark DataFrames, Part 1|Krish Naik|English (Indian)|medium]]

## Certification

[[cert:Databricks Certified Associate Developer for Apache Spark|Databricks|https://www.databricks.com/learn/certification/apache-spark-developer-associate|Tests the DataFrame API, Spark architecture and Structured Streaming basics: the core of this chapter.]]
[[cert:Databricks Certified Data Engineer Associate|Databricks|https://www.databricks.com/learn/certification/data-engineer-associate|The most requested data engineering certificate in job adverts; adds Delta Lake, Unity Catalog and pipelines on the Databricks platform.]]

## Exercises

:::exercise Lazy or not?
Which of these lines cause Spark to read data and compute: (a) `df.filter(F.col("type") == "TRANSFER")`, (b) `df.count()`, (c) `df.groupBy("type").sum("amount")`, (d) `df.write.parquet("out/")`, (e) `df.explain()`?
???
(b) and (d) are actions and trigger computation. (a) and (c) are transformations: they only build a plan. (e) prints the plan without running it.
:::

:::exercise Bucket numbers
A payment has `ts = 1765459407` (seconds). What is its 1-minute bucket number and its 1-hour bucket number? At what epoch second does its 1-minute bucket start?
???
1-minute bucket: `1765459407 // 60 = 29424323`. It starts at `29424323 × 60 = 1765459380`. 1-hour bucket: `1765459407 // 3600 = 490405`. Spark computes the same numbers from `window.start / bucket_seconds`.
:::

:::exercise Why two rows per payment?
Explain what feature would be impossible if the job only aggregated by `name_orig`, and why that feature matters for catching mules.
???
Without the `dest` rows there would be no receiver-side features (`dest_cnt_1h`, `dest_sum_24h`, and so on): you could not ask "how many transfers has this account *received* in the last hour?". Mule accounts are mostly visible on the receiving side: they suddenly receive several large transfers from unrelated senders, then cash out. Sender-only features would miss that pattern.
:::

:::exercise Output mode choice
Suppose you switched the job to `outputMode("append")`. What would happen to the freshness of features in Redis, given the 10-minute watermark?
???
In append mode an aggregation row is only emitted when it is final, that is, when the watermark passes the end of its window. With a 10-minute watermark, a 1-minute bucket would reach Redis roughly 10 minutes after it closed. The 1-hour feature would ignore the most recent ten minutes, which is exactly when fraud bursts happen. Update mode sends the running totals every 5 seconds.
:::

:::exercise Scale it out
The platform grows to 50,000 payments per second. List three changes you would make to the Spark job or its deployment.
???
Examples: run on a real cluster (Kubernetes, Databricks) with several executors instead of `local[*]`; raise `spark.sql.shuffle.partitions` to match the total cores (for example 48 or 96); increase the Kafka topic's partitions so more tasks can read in parallel; check batch duration stays under the trigger and adjust the trigger interval; keep RocksDB state and size executor memory and disk for it; and write to a Redis cluster (sharded) rather than one node, since one Redis instance would become the bottleneck.
:::
