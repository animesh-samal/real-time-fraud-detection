---
title: Networking, HTTP and JSON
part: 1
subtitle: How programs on different machines talk to each other
minutes: 40
learn: explain IP addresses, ports, DNS and localhost in plain words; read an HTTP request and response, including status codes; understand why the same Kafka broker has two addresses in this project; know the latency numbers that shape every design decision in the platform
---

## Every arrow is a network call

Go back to the platform diagram in Chapter 1. Every arrow between two boxes is a network conversation: the producer talks to Kafka, Spark talks to Redis, the bridge talks to the API, Prometheus talks to everything. When something breaks in a distributed system, it is usually one of these conversations. This chapter teaches you enough networking to reason about them.

## Addresses: IP and ports

A computer on a network has an **IP address**, like `192.168.1.24` or `10.244.0.17`. Think of it as a building's street address.

One computer runs many programs that accept connections, so each program listens on a **port**, a number from 1 to 65535. Think of ports as apartment numbers in the building. Together, `10.244.0.17:8000` means "the program listening on port 8000 of that machine".

| Port | Who listens on it in this project |
|---|---|
| 8000 | the FastAPI scoring service |
| 8001, 8002 | the producer's and bridge's metrics endpoints |
| 9092, 19092 | Redpanda (Kafka): internal and external listeners |
| 6379 | Redis |
| 5000 | MLflow |
| 9090 | Prometheus |
| 3000 | Grafana |
| 4040 | the Spark UI |

**`localhost`** (also `127.0.0.1`) is a special name meaning "this same machine". When you open `http://localhost:3000`, your browser connects to port 3000 on your own laptop.

## Names: DNS

Humans do not remember IP addresses, so the **Domain Name System** (DNS) translates names into addresses: `github.com` becomes something like `140.82.121.4`. Your computer asks a DNS server, caches the answer, and connects.

Docker Compose and Kubernetes each run their own small DNS. That is why our services can find each other by **service name**: inside the Compose network, the name `redis` resolves to the Redis container's IP, and `redis://redis:6379/0` just works. In Kubernetes, a Service named `redis` gives the same effect.

:::analogy The office building
Your laptop is an office building. `localhost` means "this building". Containers are separate small buildings in a private business park (the Docker network) with their own internal phone book (Docker's DNS). From inside the park, you call "redis". From outside the park, you can only reach a building if the park has opened a gate for it: a **published port** like `"6379:6379"` in `docker-compose.yml`, which connects your laptop's port 6379 to the container's port 6379.
:::

## The two addresses of Redpanda

Here is a real puzzle from our `docker-compose.yml` that confuses almost everyone the first time:

```yaml file=docker-compose.yml
redpanda:
  command: >-
    redpanda start --mode dev-container --smp 1 --memory 1G
    --kafka-addr internal://0.0.0.0:9092,external://0.0.0.0:19092
    --advertise-kafka-addr internal://redpanda:9092,external://localhost:19092
  ports: ["19092:19092"]
```

Why two addresses? Because a Kafka client does not just connect once. It connects, asks "who are the brokers and where are they?", and then reconnects to the address the broker **advertises**. If Redpanda advertised `redpanda:9092` to a program on your laptop, your laptop would try to look up the name `redpanda`, fail (your laptop is not inside the Docker park), and give up.

So Redpanda listens on two ports and advertises a different address on each:

- Containers connect to `redpanda:9092` and are told "use `redpanda:9092`", which works inside the network.
- Your laptop connects to `localhost:19092` (published to the host) and is told "use `localhost:19092`", which works from outside.

`0.0.0.0` in the listen address means "accept connections on every network interface", as opposed to `127.0.0.1`, which only accepts connections from the same machine. A server inside a container must listen on `0.0.0.0`, or nothing outside the container can reach it. That is why the scoring service starts with `--host 0.0.0.0`.

:::figure Inside and outside the Docker network
<svg viewBox="0 0 720 240" width="720">
<rect x="250" y="20" width="450" height="200" rx="18" fill="#ccfbf1" opacity=".5" stroke="#0d9488" stroke-dasharray="6 5"/>
<text x="475" y="45" text-anchor="middle" font-family="Inter, sans-serif" font-size="13" font-weight="700" fill="#0f766e">Docker network "fraud_default"</text>
<rect x="20" y="85" width="170" height="70" rx="12" fill="#e0e7ff" stroke="#4f46e5" stroke-width="2"/>
<text x="105" y="114" text-anchor="middle" font-family="Inter, sans-serif" font-size="14" font-weight="700" fill="#312e81">Your laptop</text>
<text x="105" y="136" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="11" fill="#312e81">localhost:19092</text>
<rect x="290" y="85" width="170" height="70" rx="12" fill="#fff" stroke="#0d9488" stroke-width="2"/>
<text x="375" y="114" text-anchor="middle" font-family="Inter, sans-serif" font-size="14" font-weight="700" fill="#0f766e">redpanda</text>
<text x="375" y="136" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="11" fill="#0f766e">:9092 and :19092</text>
<rect x="510" y="60" width="160" height="50" rx="12" fill="#fff" stroke="#7c3aed" stroke-width="2"/>
<text x="590" y="90" text-anchor="middle" font-family="Inter, sans-serif" font-size="13" font-weight="700" fill="#5b21b6">bridge</text>
<rect x="510" y="135" width="160" height="50" rx="12" fill="#fff" stroke="#0284c7" stroke-width="2"/>
<text x="590" y="165" text-anchor="middle" font-family="Inter, sans-serif" font-size="13" font-weight="700" fill="#075985">spark-features</text>
<g stroke-width="2.5" fill="none"><path d="M190 120 H288" stroke="#4f46e5"/><path d="M508 85 L462 110" stroke="#7c3aed"/><path d="M508 160 L462 135" stroke="#0284c7"/></g>
<text x="240" y="110" text-anchor="middle" font-family="Inter, sans-serif" font-size="11" fill="#4f46e5">published port</text>
<text x="590" y="210" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="11" fill="#0f766e">redpanda:9092</text>
</svg>
:::

## TCP: a reliable pipe

Most conversations in the platform use **TCP**, a protocol that turns the unreliable internet (packets get lost, duplicated, reordered) into a reliable, ordered stream of bytes between two programs. Opening a TCP connection takes a "handshake", a round trip before any data is sent. That costs time, which is why clients keep connections open and reuse them. Our bridge does exactly that with `httpx.Limits(max_keepalive_connections=...)`, and Redis clients keep a pool of open connections.

On top of TCP sit application protocols: Kafka has its own binary protocol, Redis has RESP, and web services speak **HTTP**.

## HTTP: the language of the web and of APIs

HTTP is a request and response protocol. A client sends a **request**; a server sends back a **response**. Both are mostly readable text. Here is the request the bridge sends to the scoring service, exactly as it travels over the wire:

```http
POST /score HTTP/1.1
Host: scoring:8000
Content-Type: application/json
Content-Length: 231

{"tx_id": "tx000004521-0", "ts": 1765459200.0, "type": "TRANSFER", "amount": 181000.0, ...}
```

- The first line has the **method** (`POST`), the **path** (`/score`) and the protocol version.
- Then **headers**, `Name: value` pairs with metadata. `Content-Type: application/json` tells the server how to read the body.
- A blank line, then the **body**.

And the response:

```http
HTTP/1.1 200 OK
content-type: application/json

{"tx_id":"tx000004521-0","score":0.93,"is_fraud":true,"threshold":0.41,"model_version":"3"}
```

The first line carries the **status code**, a three-digit number summarising what happened.

| Code | Meaning | When our API returns it |
|---|---|---|
| 200 OK | it worked | a payment was scored |
| 404 Not Found | no such path | you typo'd `/scroe` |
| 405 Method Not Allowed | wrong method for this path | `GET /score` instead of `POST` |
| 422 Unprocessable Entity | the body is the wrong shape | a negative amount, or a missing field |
| 500 Internal Server Error | the server crashed while handling it | a bug |
| 503 Service Unavailable | the server is up but cannot serve right now | no model loaded yet, or Redis unreachable |

The rule of thumb: 2xx means success, 4xx means *the client* did something wrong, 5xx means *the server* has a problem.

The common **methods**: `GET` reads something (`GET /healthz`), `POST` sends data to be processed (`POST /score`), `PUT` and `PATCH` update, `DELETE` removes. An API that maps resources to paths and actions to methods like this is called a **REST** API.

## Try the scoring API in your browser

The simulation below imitates the real scoring service, including its validation rules and error codes. Try sending a valid payment, then break it: remove a field, make the amount negative, use `GET` instead of `POST`, or ask for a path that does not exist.

[[sim:http]]

## JSON: the shape of the data

**JSON** (JavaScript Object Notation) is the text format of almost every API. It has only six kinds of values: objects `{"key": value}`, arrays `[1, 2, 3]`, strings `"text"`, numbers `42` or `3.14`, booleans `true`/`false`, and `null`. Keys are always strings in double quotes.

JSON maps neatly onto Python: an object becomes a `dict`, an array a `list`, `null` becomes `None`. Python's built-in `json` module converts in both directions:

```python file=src/fraud/producer.py
producer.produce(topic, key=rec["name_orig"], value=json.dumps(rec), on_delivery=_on_delivery)
```

```python file=src/fraud/serving/consumer.py
events = [json.loads(msg.value()) for msg in msgs if msg.error() is None]
```

`json.dumps` ("dump to string") turns a Python dict into JSON text for Kafka. `json.loads` ("load from string") turns the bytes back into a dict on the other side. Kafka itself never looks inside: to Kafka, a message is just bytes.

:::python The s in dumps and loads
`json.dump(obj, file)` writes to a file; `json.dumps(obj)` returns a string. Likewise `json.load(file)` and `json.loads(text)`. The trailing `s` stands for "string". The training script uses `json.dumps(summary, indent=2)` to print a pretty, indented version of the results.
:::

## curl: HTTP from the terminal

`curl` sends HTTP requests from the command line. You will use it constantly.

```bash
curl localhost:8000/healthz                       # GET, print the body
curl -i localhost:8000/healthz                    # -i: also print status line and headers
curl -s localhost:8000/score \
     -H 'content-type: application/json' \
     -d '{"tx_id": "t1", ...}'                    # -d sends a body, which makes it a POST
curl -sf localhost:8000/readyz                    # -f: exit with an error code on 4xx/5xx
```

:::try See real status codes
With the platform running:

```bash
curl -i localhost:8000/healthz            # 200
curl -i localhost:8000/nope               # 404
curl -i localhost:8000/score              # 405: GET is not allowed on /score
curl -i localhost:8000/score -H 'content-type: application/json' -d '{"tx_id": "x"}'   # 422
```

Read the body of the 422 response carefully. FastAPI tells you exactly which fields are missing. Then open [localhost:8000/docs](http://localhost:8000/docs), click **POST /score**, then **Try it out**, and send a request from the browser. That page is generated automatically from the Python code; Chapter 17 shows how.
:::

## Numbers every engineer should know

How long things take decides how systems are designed. These are rough orders of magnitude on modern hardware:

| Operation | Time | In human terms, if 1 ns were 1 second |
|---|---|---|
| Read from CPU cache | about 1 ns | 1 second |
| Read from main memory (RAM) | about 100 ns | under 2 minutes |
| Redis lookup over the local network (round trip) | about 100 to 500 µs | 1 to 6 days |
| Read from an SSD | about 100 µs | about a day |
| Round trip inside one data centre | about 500 µs | about 6 days |
| A typical database query | 1 to 20 ms | weeks to months |
| Round trip from India to the US | about 200 ms | over 6 years |

Our scoring budget is 100 ms. Look at the table and you can see the design of the platform fall out of it: we cannot afford a database query per feature, so features live in **Redis**, in memory, and we fetch them in **one round trip** (Chapter 12 shows the pipelining trick). The model itself lives in the API's own memory, so scoring costs microseconds, not a network call.

## Summary

- An IP address finds a machine; a port finds a program on it; DNS turns names into addresses. Docker and Kubernetes give containers DNS names like `redis`.
- `localhost` means "this machine", which inside a container is the container itself. Published ports connect your laptop to containers.
- Kafka clients reconnect to the address the broker advertises, which is why Redpanda has an internal and an external listener.
- HTTP requests have a method, path, headers and body; responses have a status code. 2xx success, 4xx client error, 5xx server error.
- JSON is the data format; `json.dumps` and `json.loads` convert between JSON text and Python objects.
- Latency numbers explain why features live in memory and are fetched in one round trip.

## Watch

[[video:iYM2zFP3Zn0|HTTP Crash Course and Exploration|Traversy Media|English|40 min]]
[[video:-MTSQjw5DrM|RESTful APIs in 100 Seconds|Fireship|English|11 min]]
[[video:3rfLhqRrBn0|Animated Computer Networks Full Course for Beginners|Sunny Dimalu|English|4.5 h]]

## Certification

For networking, the classic vendor-neutral credential is CompTIA Network+. For this book's goals, it is optional: what you need is the working knowledge in this chapter, which every DevOps and data engineering interview assumes. The Kubernetes certifications in Chapter 21 test container networking in practice.

## Exercises

:::exercise Which address?
For each program, which Kafka address should it use: (a) `fraud.producer` running in Compose, (b) a Python script you run on your laptop to read the `scores` topic, (c) the `rpk` tool run with `docker compose exec redpanda rpk ...`?
???
(a) `redpanda:9092`, set by the Compose environment. (b) `localhost:19092`, the published external listener. (c) Inside the Redpanda container itself, so `localhost:9092` (or `redpanda:9092`) works; `rpk` defaults to talking to the local broker.
:::

:::exercise Status code design
The scoring service returns 503 (not 500) when the champion model is not loaded yet. Why is 503 the better choice?
???
500 says "I hit a bug". 503 says "I am working correctly but temporarily cannot serve; try again later". Load balancers, retrying clients and humans reading dashboards treat them differently: a 503 during startup is expected and retryable, while a 500 should page an engineer. Choosing the right code makes the system's behaviour readable.
:::

:::exercise Budget arithmetic
Suppose each Redis round trip takes 0.4 ms and the service needs four `HMGET` calls per payment (2 roles × 2 windows). Roughly how long would 4 separate round trips take compared with one pipelined round trip? Why does this matter more at p99 than at p50?
???
Four sequential round trips cost about 4 × 0.4 = 1.6 ms; one pipelined round trip about 0.4 ms plus a little processing. At the median this is small, but each network round trip has a long tail (an occasional 5 to 20 ms hiccup). With four round trips per request, you have four chances to hit the tail, so the slow-request percentile (p99) gets much worse. Fewer round trips means fewer chances to be unlucky.
:::

:::exercise JSON types
In the payment JSON, `"ts": 1765459200.0`. What Python type does `json.loads` produce for it? What would it produce for `"ts": 1765459200`? Why does the scoring service not care?
???
`1765459200.0` becomes a `float`, `1765459200` becomes an `int`. The service does not care because the Pydantic model declares `ts: float`, so FastAPI converts the integer to a float during validation, and the feature code calls `float(tx["ts"])` anyway. Declaring types at the boundary of a system removes a whole class of bugs.
:::
