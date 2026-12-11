---
title: Redis, the Online Feature Store
part: 2
subtitle: An in-memory data structure server, and why our API can answer in milliseconds
minutes: 50
learn: explain what Redis is and why memory makes it fast; use strings, hashes, TTLs and the commands our platform relies on (HSET, HMGET, HEXPIRE, EXPIRE); read the key design `f:{role}:{account}:{granularity}` and the bucket encoding; understand pipelines, eviction and why persistence is switched off; read redis_sink.py and feature_store.py line by line
---

## A database that lives in memory

In 2009, Salvatore Sanfilippo, an Italian developer, was building a real-time web analytics product and his MySQL database could not keep up with the writes. So he wrote his own small server that kept everything in RAM and offered simple, fast operations on data structures: lists, sets, hashes. He called it **Redis**, short for REmote DIctionary Server, and open-sourced it. Within a few years it was one of the most used databases in the world, the default answer to "we need something fast" at Twitter, GitHub, Stack Overflow and countless others.

Why is memory such a big deal? Reading from RAM takes about 100 nanoseconds. Reading from an SSD takes about 100 microseconds, a thousand times longer; a spinning disk, ten milliseconds, a hundred thousand times longer. Redis answers most commands in well under a millisecond, and the time you actually measure is dominated by the network round trip, not by Redis.

:::analogy The desk and the archive
A traditional database is a well-organised archive in the basement: it holds everything safely, but each trip downstairs takes time. Redis is the desk in front of you: small, fast, and you keep on it only what you need right now. Our platform keeps the full history in Kafka and the training data on disk; Redis holds only the last 24 hours of counters the API needs for its next request.
:::

Redis is also famously **single-threaded** for command execution: one core runs commands one after another. That sounds like a weakness but is a strength: no locks, no race conditions between commands, every command is atomic. One core of a modern CPU can still execute hundreds of thousands of simple commands per second.

## Data types, the ones we use

Redis is a server of **data structures**, each with its own commands. A key always points to one structure:

| Type | What it holds | Example commands |
|---|---|---|
| String | text or a number | `SET k v`, `GET k`, `INCR k` |
| Hash | a small dictionary: field → value | `HSET k f v`, `HGET k f`, `HMGET k f1 f2`, `HGETALL k` |
| List | an ordered list | `LPUSH`, `RPOP`, `LRANGE` |
| Set | unique members | `SADD`, `SISMEMBER` |
| Sorted set | members ordered by a score | `ZADD`, `ZRANGEBYSCORE` |

Our platform uses **hashes**: one hash per account, role and bucket size, whose fields are bucket numbers. Think of a hash as a Python `dict` stored on the server, inside the outer `dict` of all keys.

```text
key:   f:orig:C1048576:m              (role orig, account C1048576, 1-minute buckets)
       ┌──────────────┬────────────────┐
       │ field        │ value          │
       ├──────────────┼────────────────┤
       │ 29424321     │ 2:15400.00     │   2 payments totalling 15,400 in minute 29424321
       │ 29424322     │ 1:300.00       │
       │ 29424325     │ 3:91250.50     │
       └──────────────┴────────────────┘
```

The value packs two numbers, count and total, into one string `"cnt:total"` to save memory and round trips. `parse_bucket` in `features.py` splits it back:

```python file=src/fraud/features.py
def parse_bucket(value) -> tuple[float, float]:
    if value is None:
        return 0.0, 0.0
    if isinstance(value, bytes):
        value = value.decode()
    cnt, total = value.split(":")
    return float(cnt), float(total)
```

A missing bucket (`None`, because the account had no payments that minute) counts as zero. `isinstance(value, bytes)` handles clients that return raw bytes instead of strings; `value.split(":")` returns a list of two strings, which **tuple unpacking** assigns to `cnt` and `total`.

## Time to live: data that cleans itself

Every Redis key can have a **TTL** (time to live): set it with `EXPIRE key seconds` and Redis deletes the key automatically when the time runs out. `TTL key` shows the seconds remaining.

Since Redis 7.4 (2024), individual **hash fields** can have their own TTL too, with `HEXPIRE key seconds FIELDS n field...`. That is exactly what a rolling window needs: each bucket should disappear when no window can see it any more, while newer buckets in the same hash live on. Without field TTLs, an account that pays every minute would keep its hash alive forever, and the hash would collect thousands of stale buckets.

How long should a bucket live? Just longer than the widest window that reads it:

```python file=src/fraud/streaming/redis_sink.py
FIELD_TTL = {w.granularity: w.seconds + 2 * w.bucket_seconds for w in WINDOWS}
```

For 1-minute buckets: 3,600 + 120 = **3,720 seconds**. For 1-hour buckets: 86,400 + 7,200 = **93,600 seconds**. The two extra buckets of margin cover the still-open bucket and clock differences. This is a **dict comprehension**: `{key: value for item in iterable}` builds a dictionary in one expression, here `{"m": 3720, "h": 93600}`.

The simulation lets you play with one account's 1-minute hash: send payments, move the clock, and watch which buckets the API can see and when Redis forgets them.

[[sim:redis]]

## The writer: redis_sink.py

The Spark job (Chapter 11) calls this function on each partition of each micro-batch:

```python file=src/fraud/streaming/redis_sink.py
def write_buckets(client, rows: Iterable[tuple], granularity: str, batch_size: int = 1000) -> int:
    assert granularity in GRANULARITIES
    ttl = FIELD_TTL[granularity]
    pipe = client.pipeline(transaction=False)
    n = 0
    for role, account, bucket, cnt, total in rows:
        key = redis_key(role, account, granularity)
        field = str(int(bucket))
        pipe.hset(key, field, f"{int(cnt)}:{float(total):.2f}")
        pipe.hexpire(key, ttl, field)
        pipe.expire(key, ttl)
        n += 1
        if n % batch_size == 0:
            pipe.execute()
    pipe.execute()
    return n
```

Line by line:

- `assert granularity in GRANULARITIES` stops immediately with an `AssertionError` if someone passes a granularity other than `"m"` or `"h"`. Asserts document assumptions and catch bugs early.
- `client.pipeline(transaction=False)` creates a **pipeline**, explained next.
- `for role, account, bucket, cnt, total in rows:` unpacks each five-item row into five names.
- `f"{int(cnt)}:{float(total):.2f}"` is an **f-string** with a **format spec**: `:.2f` means "as a decimal with exactly two digits after the point", so `15400` becomes `"15400.00"`.
- Three commands per row: `HSET` writes the bucket, `HEXPIRE` gives that field its TTL, and `EXPIRE` refreshes the whole key's TTL so an idle account's empty hash disappears too.
- `if n % batch_size == 0: pipe.execute()` sends the queued commands every 1,000 rows, so memory stays bounded; the final `execute()` sends the remainder.
- The function returns how many rows it wrote, which makes it easy to test.

**Why overwrite rather than increment?** You might expect `HINCRBY` ("add 1 to the count"). But Spark's update mode sends each bucket's *full current total*, and after a crash Spark may replay a micro-batch. Overwriting with the full value is **idempotent**: doing it twice gives the same result as doing it once. Incrementing twice would double-count. Idempotent writes are what make "at-least-once" delivery safe, a lesson worth remembering for every pipeline you build.

:::python Iterable and type hints
`rows: Iterable[tuple]` says "anything you can loop over, whose items are tuples": a list, a generator, or Spark's partition iterator. `-> int` says the function returns an integer. Python does not enforce these hints at run time; editors, linters and readers use them. `from collections.abc import Iterable` imports the abstract type used in the hint.
:::

## Pipelines: paying the round trip once

Each command sent to Redis normally waits for its reply before the next one is sent. If the network round trip is 0.3 ms and the command itself takes 0.002 ms, almost all the time is spent waiting. A **pipeline** queues many commands on the client and sends them in one go; Redis replies with all results together.

:::figure Without a pipeline every command pays the round trip; with one, the batch pays it once
<svg viewBox="0 0 720 210" width="720">
<g font-family="Inter, sans-serif">
<text x="20" y="24" font-size="13" font-weight="700" fill="#334155">One at a time</text>
<line x1="20" y1="40" x2="700" y2="40" stroke="#cbd5e1"/>
<line x1="20" y1="90" x2="700" y2="90" stroke="#cbd5e1"/>
<text x="20" y="36" font-size="10" fill="#64748b">client</text><text x="20" y="104" font-size="10" fill="#64748b">redis</text>
<g stroke="#e11d48" stroke-width="2">
<line x1="60" y1="40" x2="110" y2="90"/><line x1="110" y1="90" x2="160" y2="40"/>
<line x1="160" y1="40" x2="210" y2="90"/><line x1="210" y1="90" x2="260" y2="40"/>
<line x1="260" y1="40" x2="310" y2="90"/><line x1="310" y1="90" x2="360" y2="40"/>
<line x1="360" y1="40" x2="410" y2="90"/><line x1="410" y1="90" x2="460" y2="40"/>
</g>
<text x="560" y="70" font-size="12" fill="#e11d48">4 commands = 4 round trips</text>
<text x="20" y="134" font-size="13" font-weight="700" fill="#334155">Pipelined</text>
<line x1="20" y1="150" x2="700" y2="150" stroke="#cbd5e1"/>
<line x1="20" y1="200" x2="700" y2="200" stroke="#cbd5e1"/>
<g stroke="#0d9488" stroke-width="2">
<line x1="60" y1="150" x2="110" y2="200"/><line x1="66" y1="150" x2="116" y2="200"/><line x1="72" y1="150" x2="122" y2="200"/><line x1="78" y1="150" x2="128" y2="200"/>
<line x1="128" y1="200" x2="178" y2="150"/>
</g>
<text x="560" y="180" font-size="12" fill="#0d9488">4 commands = 1 round trip</text>
</g>
</svg>
:::

`transaction=False` matters: a transactional pipeline wraps commands in `MULTI`/`EXEC` so they run as one atomic block. We do not need atomicity across buckets, so we skip that small overhead.

## The reader: feature_store.py

The scoring API reads features asynchronously (Chapter 6) so one worker can wait on many Redis calls at once:

```python file=src/fraud/serving/feature_store.py
@classmethod
def from_url(cls, url: str) -> FeatureStore:
    return cls(redis.from_url(url, decode_responses=True, socket_timeout=0.25, socket_connect_timeout=1.0))

async def fetch(self, tx: Mapping) -> dict[tuple[str, str], list]:
    ts = float(tx["ts"])
    accounts = {"orig": tx["name_orig"], "dest": tx["name_dest"]}
    plan = []
    async with self.client.pipeline(transaction=False) as pipe:
        for role in ROLES:
            for w in WINDOWS:
                fields = [str(b) for b in bucket_range(ts, w)]
                pipe.hmget(redis_key(role, accounts[role], w.granularity), fields)
                plan.append((role, w.name))
        results = await pipe.execute()
    return dict(zip(plan, results, strict=True))
```

- `@classmethod` makes `from_url` a method called on the class (`FeatureStore.from_url(...)`) that receives the class as `cls`. It is the conventional way to write an alternative constructor.
- `redis.asyncio` is the async version of the `redis-py` client. `decode_responses=True` returns strings instead of bytes. `socket_timeout=0.25` means a Redis call that takes longer than 250 ms raises an error instead of hanging: the API would rather fail fast (and answer 503) than keep a payment waiting.
- Two nested loops queue four `HMGET` commands (two roles × two windows). `bucket_range(ts, w)` lists the buckets visible to this event: up to 60 minute-buckets for the 1-hour window, up to 24 hour-buckets for the 24-hour window.
- `HMGET key f1 f2 ...` returns the values of many fields at once, in order, with `None` for missing fields.
- `async with ... as pipe:` is an **asynchronous context manager**: it sets up the pipeline and guarantees cleanup even on errors. `await pipe.execute()` sends all four commands in one round trip and suspends this request until the reply arrives, letting the worker serve other requests meanwhile.
- `zip(plan, results, strict=True)` pairs each label with its result; `strict=True` raises an error if the two lists have different lengths, a cheap guard against subtle bugs. `dict(...)` turns the pairs into `{("orig", "1h"): [...], ...}`.

So one prediction costs **one round trip** to Redis carrying about 168 field lookups. That is why the feature step takes about a millisecond.

## Memory, eviction and persistence

Look at how Docker Compose starts Redis:

```yaml file=docker-compose.yml
command: ["redis-server", "--save", "", "--appendonly", "no", "--maxmemory", "1gb", "--maxmemory-policy", "volatile-ttl"]
```

- `--maxmemory 1gb`: never use more than 1 GB. Memory is the scarce resource of an in-memory database.
- `--maxmemory-policy volatile-ttl`: when full, evict keys that have a TTL, those closest to expiring first. Other policies include `noeviction` (refuse writes), `allkeys-lru` (evict the least recently used) and `allkeys-lfu` (least frequently used). For us, the bucket closest to expiry is the least valuable, so volatile-ttl is a natural fit.
- `--save ""` and `--appendonly no`: **persistence off**. Redis can write snapshots (RDB) or an append-only log of every write (AOF) to disk so data survives restarts. We do not need either: if Redis restarts empty, the Spark job refills it from Kafka within minutes, and features are slightly low in the meantime. Turning persistence off saves disk I/O and keeps latency flat. Decide this per use case: for a cache or derived data, off is fine; for data that exists nowhere else, never.

:::deep When one Redis is not enough
A single Redis node handles a lot, but not everything. **Replication** adds read replicas that copy the primary. **Redis Sentinel** watches the primary and promotes a replica if it dies. **Redis Cluster** shards keys across many primaries by hashing the key into 16,384 slots. Our key design would shard nicely, since each account's keys are independent. Managed services (AWS ElastiCache, Azure Cache, Redis Cloud) run these for you. Note also that in 2024 Redis changed its licence, and the Linux Foundation forked the last open-source version as **Valkey**; Redis 8 (2025) added an open-source AGPL option again. You will see both names in industry.
:::

## Try it on the platform

:::try Look inside the feature store
With the stack running and the producer sending events:

1. Open a Redis shell: `docker compose exec redis redis-cli`.
2. Count keys: `DBSIZE`. Find a few feature keys: `SCAN 0 MATCH f:orig:* COUNT 100`.
3. Pick a key ending in `:m` and read it: `HGETALL f:orig:C123456789:m` (use one from your scan). Each field is a minute number; each value `count:total`.
4. Check its lifetimes: `TTL <key>` for the whole key, and `HTTL <key> FIELDS 1 <field>` for one bucket. You should see numbers below 3,720.
5. Convert a field back to a time in another terminal: `date -u -d @$((29424321*60))` (replace the number with your field).
6. Watch writes live: `MONITOR` prints every command Redis receives. You will see bursts of `HSET`, `HEXPIRE`, `EXPIRE` every five seconds (Spark's trigger) and `HMGET` for every scored payment. Press Ctrl+C quickly; MONITOR is expensive.
7. Check memory: `INFO memory` and look at `used_memory_human`.

Then try the API's failure handling: `docker compose stop redis`, send a `curl` to `/score` as in Chapter 1, and you should get a 503. Start Redis again with `docker compose start redis`.
:::

## Summary

- Redis keeps data in memory and executes commands on one thread: sub-millisecond, atomic operations.
- It serves data structures; we use hashes, one per role, account and bucket size, with bucket numbers as fields and `"cnt:total"` as values.
- Field TTLs (`HEXPIRE`, Redis 7.4+) make rolling windows self-cleaning; TTL = window + two buckets.
- The writer overwrites full totals, so replays are idempotent; pipelines batch commands into one round trip.
- The reader issues four `HMGET`s in one async pipeline per prediction, with a 250 ms timeout to fail fast.
- maxmemory with volatile-ttl bounds memory; persistence is off because Kafka can rebuild everything.

## Watch

[[video:G1rOthIU-uo|Redis in 100 Seconds|Fireship|English|2 min]]

:::watch Going further
Redis University (free, from Redis itself) has short video courses such as "Introduction to Redis Data Structures". Search for it on redis.io; it pairs well with the certification below.
:::

## Certification

[[cert:Redis Certified Developer|Redis|https://redis.io/university/certification/|Covers data structures, commands, pipelines, expiry and memory management, exactly the concepts this chapter uses.]]

## Exercises

:::exercise Which buckets?
An event arrives at `ts = 1765459407`. Using `bucket_range`, which minute-buckets does the 1-hour window read? How many is that?
???
`hi = floor(1765459407 / 60) - 1 = 29424323 - 1 = 29424322`. `lo = ceil((1765459407 - 3600) / 60) = ceil(29424263.45) = 29424264`. So buckets 29424264 to 29424322 inclusive: 59 buckets. The current minute (29424323) is excluded because it is still open, and the bucket at the very start of the window is partly outside it, so it is excluded too.
:::

:::exercise Idempotency
Spark replays a micro-batch after a crash. Show what happens to a bucket holding `2:500.00` if the sink used `HINCRBY`-style increments for one new payment of 100, versus the current overwrite.
???
With increments, the first run makes it `3:600.00`, and the replay adds again: `4:700.00`, which is wrong. With overwrites, Spark sends the bucket's full value `3:600.00` both times, and the result is `3:600.00` either way: correct.
:::

:::exercise Pipeline arithmetic
A round trip to Redis costs 0.4 ms. How long would `fetch` take if it sent its four `HMGET`s one at a time, versus pipelined? What if it used `HGET` for each of the 168 fields individually?
???
Four sequential round trips: about 1.6 ms. Pipelined: about 0.4 ms. 168 individual `HGET`s without a pipeline: about 67 ms, more than the whole latency budget. That is why both batching (`HMGET`) and pipelining matter.
:::

:::exercise Pick an eviction policy
For each case choose a maxmemory policy: (a) a cache of rendered web pages, none with TTLs; (b) a job queue where losing an item is unacceptable; (c) our feature store.
???
(a) `allkeys-lru` or `allkeys-lfu`: evict the least useful pages. (b) `noeviction`: Redis refuses writes when full rather than silently dropping jobs, and you add memory or alerting. Also enable persistence for a queue. (c) `volatile-ttl`, as configured: evict the buckets nearest expiry.
:::

:::exercise Design a new feature
You want a feature "number of distinct receivers this sender paid in the last hour". Which Redis data type would you use, and what would the key look like?
???
A set per sender and bucket, or better a HyperLogLog (`PFADD`/`PFCOUNT`), which estimates distinct counts in about 12 KB regardless of size. For example key `u:orig:{account}:{minute}` with `PFADD key receiver_id` and a TTL of 3,720 s; at scoring time `PFCOUNT` over the 60 minute keys merges them into a single estimate. Plain sets would be exact but use more memory.
:::
