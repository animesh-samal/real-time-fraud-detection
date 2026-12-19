---
title: Performance, Latency and Load Testing
part: 4
subtitle: Percentiles, queues, and why a service that is fine at 500 per second can fall apart at 800
minutes: 45
learn: distinguish latency from throughput; read percentiles (p50, p95, p99) and explain why averages mislead; apply Little's law; understand utilisation and the queueing knee; know open versus closed load models; read the k6 script and the README's results; plan a load test of your own
---

## Two different questions

**Latency** asks: how long does one request take? **Throughput** asks: how many requests per second can the system handle? They are related but not the same. A motorway can carry thousands of cars per hour (throughput) while each car takes twenty minutes to cross the city (latency). Adding lanes raises throughput without making any car faster; a traffic jam raises latency without changing how many lanes there are.

A payment system cares about both. A fraud check sits inside the payment's critical path: the customer is waiting at a till or on a checkout page, and the payment network gives the bank only a few hundred milliseconds in total. Our target, written into the load test, is **p95 latency under 100 ms**.

## Percentiles, not averages

Suppose 99 requests take 10 ms and one takes 1,000 ms. The **average** is 19.9 ms, a number no request actually experienced. Averages hide the slow tail, and the tail is what users remember.

Instead we use **percentiles**. The **p95** is the latency under which 95% of requests complete; 5% are slower. **p50** is the median, the typical request. **p99** is the slowest one in a hundred.

| Percentile | Meaning | Our result at 500 events/s |
|---|---|---|
| p50 | typical request | (lower than p95) |
| p95 | 1 in 20 requests is slower | **48 ms** |
| p99 | 1 in 100 requests is slower | **92 ms** |

Why care about 1 in 100? Because at 500 payments per second, "1 in 100" happens five times every second. And when one page load calls ten services, the chance that at least one hits its p99 is about 10%. Tail latency is everyone's problem at scale.

## Little's law

One of the most useful equations in computing, proved by John Little in 1961:

> **L = λ × W**: the average number of requests in the system equals the arrival rate times the average time each spends in it.

At 500 requests per second with an average latency of 20 ms, there are on average 500 × 0.020 = **10 requests in flight** at any moment. That tells you how much concurrency you need. The bridge caps concurrency at 64 (its `Semaphore`); the k6 test pre-allocates 100 virtual users and allows up to 400. If latency rose to 200 ms at 500 per second, you would need 100 in flight, and the bridge's cap of 64 would start throttling.

## Utilisation and the queueing knee

Here is the most important idea in this chapter. When requests arrive at random moments (as real traffic does), they sometimes bunch up, and a bunch must wait in a **queue**. The busier the server, the longer the queues. Queueing theory gives a striking result for a simple single-server queue: the average waiting time grows like

> **wait ∝ utilisation / (1 − utilisation)**

At 50% utilisation the factor is 1. At 80%, it is 4. At 90%, 9. At 95%, 19. Latency does not rise gently with load; it **bends sharply upwards** as utilisation approaches 100%. That bend is the **knee**.

That is exactly what the README's results show. At 500 events per second, p95 is 48 ms. At 800 events per second, only 60% more load, p95 is **186 ms**, almost four times worse. The four-core test machine was also running Kafka, Spark, Redis, MLflow and the live producer; at 800 per second the scoring workers were near saturation and requests queued.

Feel the knee yourself:

[[sim:latency]]

The practical lessons:

- Plan capacity for **60 to 70% utilisation** at peak, not 100%. The headroom absorbs bursts.
- Scale out **before** the knee. That is why the Kubernetes autoscaler (Chapter 21) targets 70% CPU.
- When latency suddenly explodes, suspect saturation first, not a bug.

## Open and closed load models

How you generate load changes what you measure.

- **Closed model**: a fixed number of virtual users, each sending a request, waiting for the reply, then sending the next. If the server slows down, users send fewer requests, so the load drops automatically. Convenient, but it hides queueing: the test politely backs off exactly when the system is struggling. This mistake has a name: **coordinated omission**.
- **Open model**: requests arrive at a fixed rate regardless of how fast the server answers, like real customers who do not know or care that your server is busy. This exposes the knee honestly.

Payments arrive independently, so our test uses an open model.

## Reading the k6 script

**k6** is an open-source load testing tool from Grafana Labs, scripted in JavaScript.

```javascript file=loadtest/score.js
export const options = {
  discardResponseBodies: true,
  scenarios: {
    score: {
      executor: "constant-arrival-rate",
      rate: Number(__ENV.RATE || 500),
      timeUnit: "1s",
      duration: __ENV.DURATION || "2m",
      preAllocatedVUs: Number(__ENV.VUS || 100),
      maxVUs: Number(__ENV.MAX_VUS || 400),
    },
  },
  thresholds: {
    http_req_failed: ["rate<0.001"],
    http_req_duration: ["p(95)<100"],
  },
  summaryTrendStats: ["avg", "med", "p(90)", "p(95)", "p(99)", "max"],
};
```

- `constant-arrival-rate` is the **open model**: start 500 iterations per second, whatever happens. k6 uses as many **virtual users** (VUs) as needed to keep up, from the 100 pre-allocated up to 400.
- `__ENV.RATE || 500` reads an environment variable with a default. In JavaScript, `||` works like Python's `or`.
- **Thresholds** turn the test into a pass/fail check: fewer than 0.1% failed requests and p95 under 100 ms. k6 exits with an error if either is broken, so the test can gate a CI pipeline.
- `discardResponseBodies: true` saves memory; we only check status codes.

```javascript file=loadtest/score.js
export default function () {
  const tx = Object.assign({}, payloads[Math.floor(Math.random() * payloads.length)]);
  tx.ts = Date.now() / 1000;
  tx.tx_id = `k6-${__VU}-${__ITER}`;
  tx.name_orig = `${tx.name_orig}.k6.${__VU}.${__ITER}`;
  tx.name_dest = `${tx.name_dest}.k6.${__VU}.${__ITER}`;
  const res = http.post(`${BASE_URL}/score`, JSON.stringify(tx), {
    headers: Object.assign(
      { "Content-Type": "application/json" },
      __ENV.SCORING_API_KEY ? { Authorization: `Bearer ${__ENV.SCORING_API_KEY}` } : {},
    ),
  });
  check(res, { "status 200": (r) => r.status === 200 });
}
```

Each iteration copies a random payload (`Object.assign({}, ...)` is a shallow copy, like Python's `dict(...)`), stamps it with the current time, and gives it unique account names. The comment in the script explains why: replaying 20,000 payloads at 500 per second would make the same accounts appear thousands of times, turning everyone into a high-velocity outlier. This test measures serving latency, not model behaviour. `SharedArray` loads `payloads.json` once and shares it read-only across all VUs to save memory. The backtick strings `` `k6-${__VU}` `` are JavaScript's template literals, the equivalent of Python f-strings. The `headers` expression adds an `Authorization` header only when `SCORING_API_KEY` is set, mirroring the API's optional key (Chapter 17).

## Where the time goes

Inside the service, three histograms split the latency (Chapter 22 shows them in Grafana):

- `fraud_feature_fetch_seconds`: the Redis round trip, usually around a millisecond.
- `fraud_model_inference_seconds`: LightGBM prediction, typically well under a millisecond for one row.
- `fraud_score_latency_seconds`: the whole handler.

k6 measures from outside, so its numbers also include HTTP parsing, the network and, crucially, **waiting for a free worker**. When k6's p95 is 48 ms but the handler's own p95 is a few milliseconds, the difference is queueing. To improve it you add capacity (more workers or replicas) or reduce work per request; micro-optimising the handler would barely help.

## Batching: fewer, bigger requests

For a single payment, an HTTP round trip, JSON parsing and a one-row model call are tiny. Multiply them by every event in a stream and the fixed costs dominate. `POST /score/batch` takes up to 1,000 transactions and does the work once: one Redis pipeline fetches every event's buckets, `np.vstack` builds one feature matrix, and LightGBM scores all rows in one vectorised call. The bridge sends chunks of `SCORING_BATCH_SIZE` events (100 by default).

Measured on one 4 vCPU host, with one uvicorn worker, a local Redis and the client on the same machine (no Kafka or Spark), scoring 10,000 events with 64 requests in flight:

| Mode | Throughput |
|---|---|
| One request per event | 454 events/s |
| Batches of 100 | 4,386 events/s |

About ten times more events per second from the same CPU. The trade-off is latency per event: an event waits for its batch to fill and be scored together. For a stream consumer that is fine, since it already reads Kafka in batches of up to 500. A payment terminal waiting on one decision should still call `/score`, which is why both endpoints exist.

If a batch is rejected because one event is invalid, the bridge re-sends that chunk one event at a time, so the bad event costs only itself.

## Try it on the platform

:::try Run the load test and find the knee
1. Generate payloads (once): `pip install -e . && python loadtest/make_payloads.py`.
2. Run at 300 events per second for one minute: `K6_RATE=300 K6_DURATION=1m docker compose --profile loadtest run --rm --no-deps k6`. Note p95 and p99 in the summary and whether the thresholds passed (green ticks).
3. Repeat at 500, 700 and 900. Plot p95 against rate on paper. Where is your machine's knee?
4. While a test runs, watch Grafana's **Service latency** panel and compare the in-service p95 with k6's p95.
5. Make the knee move: stop Spark (`docker compose stop spark-features`) to free CPU and repeat the 700 run. Then start it again.
:::

## Summary

- Latency is time per request; throughput is requests per time. Measure both.
- Use percentiles; averages hide the tail. p95 and p99 matter at scale.
- Little's law, L = λ × W, sizes concurrency.
- Waiting time explodes as utilisation nears 100%: the knee. Plan for headroom and scale out before it.
- Use open-model (constant arrival rate) load tests to avoid coordinated omission.
- The project's k6 test enforces p95 < 100 ms and < 0.1% errors; results: p95 48 ms at 500/s, 186 ms at 800/s.

## Watch

[[video:gvounvDSDGg|Basics of load testing with k6 and Grafana in 20 minutes|k6|English|20 min]]

:::watch Going further
Search for Gil Tene's talk "How NOT to Measure Latency": the classic explanation of percentiles and coordinated omission, full of memorable examples.
:::

## Certification

There is no widely recognised certification specifically for load testing. Grafana Labs offers free k6 learning material on its website. The performance concepts in this chapter appear in the cloud architecture certifications (for example AWS Solutions Architect Associate) and in the Prometheus Certified Associate (Chapter 22).

## Exercises

:::exercise Average versus p95
Ten requests took 12, 11, 13, 12, 10, 14, 12, 11, 13 and 250 ms. Compute the average and the median. Which describes the typical request better?
???
Sum = 358, average = 35.8 ms. Sorted: 10, 11, 11, 12, 12, 12, 13, 13, 14, 250; median = (12 + 12) / 2 = 12 ms. The median describes the typical request; the average is dragged up by one outlier and matches no request. With only ten samples, p95 is effectively the maximum, 250 ms.
:::

:::exercise Little's law
The bridge allows at most 64 requests in flight. If the API's latency is 40 ms, what is the bridge's maximum throughput? At 150 ms?
???
λ = L / W. At 40 ms: 64 / 0.040 = 1,600 requests per second. At 150 ms: 64 / 0.150 ≈ 427 per second. If the producer sends more than that, the bridge falls behind and Kafka consumer lag grows.
:::

:::exercise The knee
Using wait ∝ ρ / (1 − ρ), by what factor does queueing delay grow when utilisation goes from 60% to 90%?
???
At 60%: 0.6 / 0.4 = 1.5. At 90%: 0.9 / 0.1 = 9. Queueing delay grows by a factor of 6 for a 50% increase in load.
:::

:::exercise Spot the closed model
A colleague runs a load test with 50 virtual users looping as fast as possible and reports "p95 30 ms at 1,200 requests per second". Why might this be misleading?
???
It is a closed model: each user waits for its response before sending the next. If the server slows, users send less, so requests never pile up the way real independent traffic would. The 1,200 per second is whatever the system happened to manage, not a controlled arrival rate, and the p95 hides the queueing that real traffic at that rate would suffer (coordinated omission). An open-model test at a fixed rate of 1,200 per second could show much worse latency.
:::
