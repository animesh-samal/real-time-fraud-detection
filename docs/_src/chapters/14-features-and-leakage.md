---
title: Features, Leakage and Training-Serving Skew
part: 3
subtitle: The 21 numbers, the point-in-time rule, and the bug that makes models look brilliant and fail in production
minutes: 55
learn: describe every one of the platform's 21 features and the fraud pattern each one targets; explain label leakage and why it inflates offline scores; apply the point-in-time rule to rolling windows; understand training-serving skew and how this project prevents it with one shared definition and a test; know what a feature store is
---

## Features are where the knowledge lives

A model only sees numbers. It cannot look at a payment and "notice" that the sender emptied their account; we must hand it a number that says so. Choosing and computing those numbers is **feature engineering**, and in practice it matters more than the choice of algorithm. A mediocre model with excellent features beats an excellent model with mediocre features almost every time.

Recall the fraud story the synthetic data models (from `paysim.py`): a criminal takes over an account, **transfers** its whole balance to a **mule** account, and the mule immediately **cashes out**. Mules receive many such transfers from unrelated victims. Every feature below exists to make some part of that story visible.

## The 21 features

They are defined once, in `features.py`, in three groups:

```python file=src/fraud/features.py
ROLLING_FEATURES = [f"{role}_{stat}_{w.name}" for role in ROLES for w in WINDOWS for stat in ("cnt", "sum")]
DERIVED_FEATURES = ["orig_avg_24h", "amount_to_avg_24h"]
FEATURE_NAMES = EVENT_FEATURES + ROLLING_FEATURES + DERIVED_FEATURES
```

The list comprehension has three `for` clauses, which nest left to right: for each role, for each window, for each stat. It produces 2 × 2 × 2 = 8 names, `orig_cnt_1h`, `orig_sum_1h`, `orig_cnt_24h`, and so on. List concatenation with `+` then joins the three groups. The order of `FEATURE_NAMES` matters: it is the order of columns the model was trained on.

### Event features (11): about this payment alone

| Feature | Meaning | Why it helps |
|---|---|---|
| `amount` | the payment amount | fraud tends to be large |
| `log_amount` | `log(1 + amount)` | compresses huge ranges; useful for many models, harmless for trees |
| `type_code` | PAYMENT=0, TRANSFER=1, CASH_OUT=2, DEBIT=3, CASH_IN=4 | fraud happens only in TRANSFER and CASH_OUT |
| `hour_of_day` | 0 to 23, from the timestamp | fraud bursts are less tied to normal daily rhythms |
| `old_balance_orig`, `new_balance_orig` | sender's balance before and after | |
| `old_balance_dest`, `new_balance_dest` | receiver's balance before and after | |
| `orig_balance_error` | `old - amount - new` for the sender | should be 0; anomalies in bookkeeping are suspicious |
| `dest_balance_error` | `old + amount - new` for the receiver | same, on the receiving side |
| `drains_account` | 1 if the amount is at least the whole balance | the classic takeover signal: empty the account |

```python file=src/fraud/features.py
"drains_account": float(obo > 0 and amount >= obo),
```

A comparison like `amount >= obo` produces a Python `bool`; `and` combines two of them; `float(True)` is `1.0`. Models need numbers, so booleans become 0.0 and 1.0.

### Rolling features (8): about recent history

For each role (sender `orig`, receiver `dest`) and each window (1 hour, 24 hours), a count (`cnt`) and a sum (`sum`) of payments in that window. `dest_cnt_1h` is the mule detector: an account that received seven transfers in the last hour, when it usually receives none, is screaming. These are the features that need the whole streaming pipeline of Part 2.

### Derived features (2): comparisons

```python file=src/fraud/features.py
def derived_features(feats: dict[str, float]) -> dict[str, float]:
    cnt, total = feats["orig_cnt_24h"], feats["orig_sum_24h"]
    avg = total / cnt if cnt > 0 else 0.0
    feats["orig_avg_24h"] = avg
    feats["amount_to_avg_24h"] = feats["amount"] / (avg + 1.0)
    return feats
```

`orig_avg_24h` is the sender's average payment over the last day. `amount_to_avg_24h` asks "how unusual is this amount *for this customer*?": ₹90,000 is normal for a business, alarming for a student whose average is ₹600. The `+ 1.0` avoids dividing by zero for new customers. `total / cnt if cnt > 0 else 0.0` is Python's **conditional expression**: `A if condition else B`.

## Label leakage: the model that cheats

**Leakage** happens when a feature contains information that would not be available at the moment of prediction, usually information that is correlated with the label because it comes from the future or from the label itself.

A blatant example: a feature "was this account frozen within 7 days?". Frozen accounts are mostly fraud cases, so the model would learn to rely on it and score brilliantly in testing. In production, at payment time, nobody knows yet whether the account will be frozen; the feature is always "no", and the model is useless.

Rolling windows leak in subtler ways. Suppose we computed `orig_cnt_1h` as "payments by this sender in the hour *around* this payment", or even "in the hour up to and *including* this payment". Then:

- the feature counts the payment itself, which the live system would not have aggregated yet;
- for a fraud burst of five transfers, the first transfer's feature would already "know" about the four that follow.

The model learns "high counts mean fraud" from features that saw the future, scores beautifully offline, and then disappoints in production where features only ever look backwards. The simulation shows exactly this.

[[sim:leakage]]

## The point-in-time rule

`features.py` states the rule in its docstring:

> An event at time `t` only sees buckets that closed at or before `t` and started inside the window. The event itself, and anything in the still-open bucket, is never included.

```python file=src/fraud/features.py
def bucket_range(ts: float, window: Window) -> range:
    """Bucket indices visible to an event at ``ts`` for ``window``."""
    b = window.bucket_seconds
    hi = math.floor(ts / b) - 1
    lo = math.ceil((ts - window.seconds) / b)
    return range(lo, hi + 1)
```

- `math.floor(ts / b)` is the bucket that contains `ts`, still open. Subtracting 1 gives the last **closed** bucket, `hi`.
- `math.ceil((ts - window.seconds) / b)` is the first bucket that **starts** inside the window, `lo`.
- `range(lo, hi + 1)` includes both ends, because Python ranges stop *before* their end value.

Excluding the still-open bucket costs a little freshness: payments from the last few seconds up to one minute are not counted. In exchange, it buys two things. First, **no leakage**: the event never sees itself or anything after it. Second, **tolerance to streaming lag**: Spark writes buckets every five seconds, so the open bucket in Redis is always incomplete anyway. By ignoring it on both paths, training and serving see identical numbers even though the live pipeline lags slightly.

The test suite checks the rule with a tiny hand-built example:

```python file=tests/test_features.py
# Event 1 (t=70) sees bucket [0,60) only after it closes: includes event 0.
# Event 2 (t=75) shares bucket [60,120) with event 1, which is still open: excluded.
# Event 3 (t=200) sees buckets up to [120,180): events 0, 1, 2.
assert f["orig_cnt_1h"].tolist() == [0, 1, 1, 3]
assert f["orig_sum_1h"].tolist() == [0, 100, 100, 600]
```

## Training-serving skew

Even without leakage, a model can fail because the features it was trained on are computed *differently* from the features it receives in production. That is **training-serving skew**, and it is one of the most common causes of ML systems quietly underperforming. Typical causes:

- Two implementations: a data scientist writes the training features in pandas, an engineer rewrites them in Java for production, and they disagree on an edge case (time zones, missing values, rounding, inclusive versus exclusive boundaries).
- Different data: training uses a cleaned historical table; production sees raw, late, duplicated events.
- Different timing: training computes features with all data present; production computes them with whatever has arrived.

Our project defends against skew three ways:

1. **One definition.** `features.py` holds both the online path (`online_features`, used by the API with Redis buckets) and the offline path (`offline_features`, used by training with a vectorised algorithm from Chapter 7). Window sizes, bucket sizes, roles and the point-in-time rule are constants shared by both, and by the Spark job.
2. **One rule that tolerates lag.** The point-in-time rule makes both paths ignore exactly the data the live system might not have yet.
3. **A test that compares them.** `test_offline_matches_online` builds a simulated, fully caught-up Redis from 60,000 synthetic payments, computes every feature through the online path for 600 sampled payments, and asserts it matches the offline matrix to within 0.0001:

```python file=tests/test_features.py
for i in idx:
    tx = small_df.iloc[i].to_dict()
    online = online_features(tx, fetch(store, tx))
    np.testing.assert_allclose(
        [online[n] for n in FEATURE_NAMES], offline.iloc[i].to_numpy(), rtol=1e-9, atol=1e-4, err_msg=f"row {i}"
    )
```

`np.testing.assert_allclose` compares arrays of floats with tolerances (exact equality is fragile with floating point: `0.1 + 0.2 != 0.3`). If someone changes the online path without the offline one, this test fails in CI before any model is trained on mismatched features. Remember Chapter 6's experiment: break `bucket_range` and seven of the eight feature tests fail.

There is one more guard, at serving time. `ModelStore.refresh` refuses to load a model whose saved feature names differ from the current `FEATURE_NAMES`:

```python file=src/fraud/serving/models.py
if tuple(model.feature_names) != tuple(FEATURE_NAMES):
    log.error("%s v%s feature mismatch; keeping previous model", role, model.version)
    continue
```

## Feature stores

As companies build dozens of models, they keep re-implementing the same features and fighting the same skew. A **feature store** is the infrastructure answer: a system that defines features once, computes them in batch and streaming, stores them **offline** (a big table with full history, for training with point-in-time-correct joins) and **online** (a low-latency key-value store, for serving), and keeps the two consistent. Popular ones are **Feast** (open source), **Tecton**, **Hopsworks**, and the built-in feature stores of Databricks, AWS SageMaker and Google Vertex AI.

Our platform is a hand-built, minimal feature store: `features.py` is the definition, Spark is the streaming compute, Redis is the online store, and `offline_features` recomputes history for training. Building one by hand is the best way to understand what the products do for you.

## Try it on the platform

:::try See the features of a real request
1. Pick a sender who has recent history. In Redis: `docker compose exec redis redis-cli --scan --pattern 'f:orig:*:m' | head -1`, then note the account name between `f:orig:` and `:m`.
2. Send a payment from that account with the current time, as in Chapter 1, but set `"name_orig"` to that account and `"ts"` to `$(date +%s)`.
3. Now compute its rolling features by hand. Read the hash with `HGETALL`, find the current minute with `echo $(( $(date +%s) / 60 ))`, and add up the counts of fields from 59 minutes ago up to one minute ago. That is `orig_cnt_1h` exactly as the API computed it.
4. Run the skew test yourself: `pytest tests/test_features.py -k offline_matches_online -v`.
:::

## Summary

- Features encode domain knowledge; ours target the takeover, drain and mule pattern: 11 event features, 8 rolling window features, 2 derived comparisons.
- Leakage means using information unavailable at prediction time; it inflates offline scores and fails in production.
- The point-in-time rule: only closed buckets that started inside the window. It prevents leakage and tolerates streaming lag.
- Training-serving skew means different feature values offline and online. One shared definition, a lag-tolerant rule, a comparison test and a load-time name check prevent it here.
- Feature stores productise this pattern: offline and online stores kept consistent.

## Watch

[[video:Gv9_4yMHFhI|A Gentle Introduction to Machine Learning|StatQuest with Josh Starmer|English|13 min]]

:::watch Going further
Search YouTube for "data leakage machine learning" and for "Feast feature store tutorial". Talks by the Feast maintainers and by Tecton explain point-in-time joins with good diagrams; the vocabulary will now feel familiar.
:::

## Certification

[[cert:Databricks Certified Machine Learning Associate|Databricks|https://www.databricks.com/learn/certification/machine-learning-associate|Includes feature engineering and the Databricks Feature Store, with point-in-time lookups.]]

## Exercises

:::exercise Count the features
Without looking: how many rolling features would there be if we added a third window (`7d`) and a third stat (`max`)?
???
2 roles × 3 windows × 3 stats = 18 rolling features (instead of 8), so 11 + 18 + 2 = 31 features in total.
:::

:::exercise Leaky or not?
For each candidate feature, say whether it leaks: (a) the receiver's number of incoming transfers in the previous 24 hours; (b) whether the sender filed a complaint within 30 days; (c) the sender's balance after this payment; (d) the number of payments the sender makes in the next 10 minutes.
???
(a) No, it only uses the past. (b) Yes: the complaint happens after the payment and is strongly linked to fraud. (c) No, in this dataset the post-payment balance is part of the payment record, available at scoring time. (In a real bank you would check: is it really known before the decision?) (d) Yes: it uses the future.
:::

:::exercise Apply the rule
Using 1-minute buckets and a 1-hour window, an account has payments at 10:00:30, 10:01:10, 10:01:50 and 11:00:20 (all the same day). For the payment at 11:00:20, which earlier payments are counted in `orig_cnt_1h`?
???
The visible buckets are those that started at or after 10:00:20 (rounded up: the 10:01 bucket) and closed by 11:00:20 (the last closed bucket is 10:59). So the window covers buckets 10:01 to 10:59. The payments at 10:01:10 and 10:01:50 count (2). The payment at 10:00:30 is in the 10:00 bucket, which started before the window, so it is excluded. The payment itself is in the open 11:00 bucket and is excluded. Answer: 2.
:::

:::exercise Find the skew
An engineer "optimises" the API by computing `hour_of_day` in the server's local time zone (IST) instead of UTC. Training is unchanged. What happens, and which test would catch it?
???
Production `hour_of_day` would be shifted by 5.5 hours (rounded) relative to training, so the model would interpret every payment as happening at a different time of day: training-serving skew. `test_offline_matches_online` compares every feature of the online path against the offline path, so it would fail on `hour_of_day` (assuming the test machine's time zone also differs from UTC, or the change used an explicit IST offset).
:::

:::exercise Why `+ 1.0`?
In `amount_to_avg_24h = amount / (avg + 1.0)`, what would happen without the `+ 1.0` for a brand-new customer, and why not use `if avg > 0` instead?
???
A new customer has `avg = 0`, so the division would raise `ZeroDivisionError` in Python, or produce infinity in NumPy. An `if` would also work, but then all new customers get some arbitrary fixed value; with `+ 1.0` the feature smoothly becomes "the amount itself" for new customers, which still carries information, and the same formula works vectorised in the offline path without branches.
:::
