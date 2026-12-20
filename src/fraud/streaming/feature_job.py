"""Spark Structured Streaming job: Kafka transactions -> per-account bucket aggregates in Redis.

Two queries share one source. One aggregates 1-minute buckets (read for the 1-hour
window), the other 1-hour buckets (read for the 24-hour window). Both are keyed by
payer and payee, use an event-time watermark, and upsert into Redis from executors.
"""

from __future__ import annotations

import os

from pyspark.sql import DataFrame, SparkSession
from pyspark.sql import functions as F
from pyspark.sql import types as T

from fraud.features import WINDOWS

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

KAFKA_BOOTSTRAP = os.getenv("KAFKA_BOOTSTRAP", "localhost:19092")
TOPIC = os.getenv("KAFKA_TOPIC", "transactions")
REDIS_URL = os.getenv("REDIS_URL", "redis://localhost:6379/0")
CHECKPOINT_DIR = os.getenv("CHECKPOINT_DIR", "/tmp/fraud-checkpoints")
WATERMARK = os.getenv("WATERMARK", "10 minutes")
TRIGGER = os.getenv("TRIGGER_INTERVAL", "5 seconds")
STARTING_OFFSETS = os.getenv("STARTING_OFFSETS", "latest")


def read_transactions(spark: SparkSession) -> DataFrame:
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
    """Kafka ``value`` bytes -> one row per (role, account, amount, event_time).

    Works on a streaming or a batch DataFrame, so the same code is unit-tested without Kafka.
    """
    tx = raw.select(F.from_json(F.col("value").cast("string"), SCHEMA).alias("t")).select("t.*")
    # from_json turns a malformed message into nulls. Drop those rows here: a null account
    # or timestamp would otherwise reach the Redis sink and fail the whole micro-batch.
    tx = tx.where(
        F.col("ts").isNotNull()
        & F.col("amount").isNotNull()
        & F.col("name_orig").isNotNull()
        & F.col("name_dest").isNotNull()
    )
    tx = tx.withColumn("event_time", F.col("ts").cast("timestamp")).withWatermark("event_time", WATERMARK)
    orig = tx.select(F.lit("orig").alias("role"), F.col("name_orig").alias("account"), "amount", "event_time")
    dest = tx.select(F.lit("dest").alias("role"), F.col("name_dest").alias("account"), "amount", "event_time")
    return orig.unionByName(dest)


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


def make_sink(granularity: str):
    def write_partition(rows) -> None:
        import redis

        from fraud.streaming.redis_sink import write_buckets

        client = redis.from_url(REDIS_URL)
        write_buckets(client, ((r.role, r.account, r.bucket, r.cnt, r.total) for r in rows), granularity)
        client.close()

    def write_batch(batch: DataFrame, _batch_id: int) -> None:
        import redis

        from fraud.streaming.redis_sink import mark_batch

        batch.foreachPartition(write_partition)
        client = redis.from_url(REDIS_URL)  # foreachBatch runs on the driver
        mark_batch(client, granularity)
        client.close()

    return write_batch


def main() -> None:
    spark = SparkSession.builder.appName("fraud-features").getOrCreate()
    spark.sparkContext.setLogLevel(os.getenv("SPARK_LOG_LEVEL", "WARN"))
    spark.conf.set("spark.sql.shuffle.partitions", os.getenv("SHUFFLE_PARTITIONS", "4"))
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


if __name__ == "__main__":
    main()
