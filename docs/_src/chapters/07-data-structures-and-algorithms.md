---
title: Data Structures and Algorithms You Will Actually Use
part: 1
subtitle: Big-O, hash tables, sorting, binary search and prefix sums, through the platform's own code
minutes: 60
learn: reason about how code scales with Big-O notation; understand why dictionary and set lookups are so fast; use binary search and prefix sums, the two ideas behind the platform's fastest function; read `_rolling` in features.py line by line and explain why it is O(n log n)
---

## Why algorithms matter here

The training script computes rolling-window features for one million transactions: for every transaction, "how many payments did this account make in the hour before?" and "how much money?", for two roles and two windows.

The obvious way is to loop over every transaction and, for each, scan backwards through that account's history. For one million rows with busy accounts, that is billions of steps: hours of computing. The repository's `_rolling` function does it in about a second. It uses no magic, just three classic ideas: **sorting**, **binary search** and **prefix sums**. This chapter teaches those ideas from scratch, then reads the function.

If data structures and algorithms (often shortened to DSA) have felt like interview trivia to you, this chapter is the antidote: here they are the difference between a pipeline that works and one that never finishes.

## Big-O: how cost grows

**Big-O notation** describes how the work an algorithm does grows as its input grows. We ignore constant factors and keep only the shape of the growth.

| Big-O | Name | Example in this platform | 1,000 items | 1,000,000 items |
|---|---|---|---|---|
| O(1) | constant | `dict` lookup, Redis `HGET` | 1 step | 1 step |
| O(log n) | logarithmic | binary search with `np.searchsorted` | about 10 | about 20 |
| O(n) | linear | one loop over all rows | 1,000 | 1,000,000 |
| O(n log n) | linearithmic | sorting; `_rolling` | about 10,000 | about 20,000,000 |
| O(n²) | quadratic | for each row, scan all rows | 1,000,000 | 1,000,000,000,000 |

Look at the last column. O(n²) on a million rows is a trillion steps: at a hundred million simple steps per second in Python, that is roughly three hours. O(n log n) is twenty million steps: a fraction of a second in NumPy. **The choice of algorithm matters far more than the speed of the computer.**

:::analogy Finding a name in a phone book
O(n): read every name from the first page until you find "Sharma". O(log n): open the book in the middle, see you are at "M", throw away the first half, open the middle of the remaining half, and so on. A million names need only about twenty halvings. O(1): someone handed you a magic index that tells you the exact page for any name. That index is a hash table.
:::

## Arrays and lists: fast by position

A Python `list` (and a NumPy array) stores items side by side in memory. Getting item number `i` is O(1): the computer calculates its address directly. Appending at the end is O(1) on average. But **searching** an unsorted list for a value is O(n): you have to look at every item. And inserting or deleting at the front is O(n), because everything after it shifts.

So `x in my_list` on a list of a million accounts can be slow. That is the problem hash tables solve.

## Hash tables: dict and set

A **hash table** stores key-value pairs so that lookup, insert and delete are O(1) on average, no matter how many items it holds. Python's `dict` and `set` are hash tables. So is a Redis hash, and so, in a sense, is Redis itself.

How? A **hash function** turns any key into a big integer. The table takes that number modulo the size of an internal array to pick a slot, and stores the item there. To look up a key, it hashes the key again and jumps straight to the slot. No scanning.

:::figure A hash table maps keys to slots by computing, not searching
<svg viewBox="0 0 720 230" width="720">
<g font-family="JetBrains Mono, monospace" font-size="13">
<g fill="#312e81"><text x="20" y="50">"C42"</text><text x="20" y="110">"C1001"</text><text x="20" y="170">"M17"</text></g>
<g fill="#475569" font-size="12"><text x="130" y="50">hash() % 8 = 5</text><text x="130" y="110">hash() % 8 = 1</text><text x="130" y="170">hash() % 8 = 6</text></g>
<g stroke="#94a3b8" stroke-width="2" fill="none"><path d="M260 46 C320 46,330 178,398 178"/><path d="M260 106 C320 106,330 58,398 58"/><path d="M260 166 C320 166,330 208,398 208"/></g>
</g>
<g font-family="Inter, sans-serif" font-size="12">
<rect x="400" y="10" width="300" height="210" rx="10" fill="#f1f5f9" stroke="#cbd5e1"/>
<g fill="#64748b"><text x="410" y="32">0</text><text x="410" y="62">1</text><text x="410" y="92">2</text><text x="410" y="122">3</text><text x="410" y="152">4</text><text x="410" y="182">5</text><text x="410" y="212">6</text></g>
<rect x="430" y="44" width="260" height="24" rx="6" fill="#e0e7ff"/><text x="440" y="61" fill="#312e81">"C1001" → 7 payments</text>
<rect x="430" y="164" width="260" height="24" rx="6" fill="#e0e7ff"/><text x="440" y="181" fill="#312e81">"C42" → 2 payments</text>
<rect x="430" y="194" width="260" height="24" rx="6" fill="#e0e7ff"/><text x="440" y="211" fill="#312e81">"M17" → 31 payments</text>
</g>
</svg>
:::

Two different keys can land in the same slot, a **collision**; hash tables handle that by probing nearby slots, and they grow their internal array before it gets too full, so collisions stay rare. That is why lookups are "O(1) *on average*".

The one rule: **keys must be hashable**, which in Python means immutable. You can use a string, number or tuple as a key, but not a list or a dict. That is why the feature store's read plan uses tuples like `("orig", "1h")` as keys.

:::python Choosing the right structure is choosing the right Big-O
```python
accounts_list = [f"C{i}" for i in range(1_000_000)]
accounts_set = set(accounts_list)

"C999999" in accounts_list    # O(n): checks up to a million items
"C999999" in accounts_set     # O(1): one hash and one jump
```
Try both with `%timeit` in IPython. The set is typically tens of thousands of times faster for this lookup.
:::

## Sorting

Sorting is O(n log n) with good algorithms. Python's built-in sort (Timsort) and pandas' `sort_values` are excellent, and both can be **stable**: items that compare equal keep their original order. The training code relies on that:

```python file=src/fraud/training/train.py
df = df.sort_values("ts", kind="stable").reset_index(drop=True)
```

Why bother sorting? Because sorted data unlocks binary search, and because time-ordered data is the natural shape of streaming problems: the time split in Chapter 13 only makes sense on sorted timestamps.

## Binary search

**Binary search** finds a value (or the place it would go) in a **sorted** array in O(log n) steps. Look at the middle item; if your target is smaller, keep the left half, otherwise the right half; repeat until one position remains.

Try it below. Pick a target and step through. Count the steps: even with 64 items it never needs more than 7, because 2⁶ = 64.

[[sim:binsearch]]

NumPy's version is `np.searchsorted(sorted_array, values, side=...)`. Given many values at once, it returns, for each, the index where it would be inserted to keep the array sorted. `side="left"` returns the position *before* any equal items, `side="right"` the position *after* them. Those two sides are how you count "items between lo and hi, inclusive": `searchsorted(a, hi, "right") - searchsorted(a, lo, "left")`.

```python
import numpy as np
a = np.array([3, 5, 5, 8, 13])
np.searchsorted(a, 5, side="left")    # 1: before the first 5
np.searchsorted(a, 5, side="right")   # 3: after the last 5
np.searchsorted(a, 9, side="left")    # 4: 9 would go between 8 and 13
```

## Prefix sums: totals of any range in O(1)

Suppose you have per-minute payment counts `[2, 0, 1, 3, 1]` and keep being asked "how many payments between minute 1 and minute 3?". Adding up the range each time costs O(length of the range). Instead, compute once the **running total**, with a zero in front:

```text
counts       =    [2, 0, 1, 3, 1]
prefix sums  = [0, 2, 2, 3, 6, 7]
```

`prefix[i]` is the total of everything *before* position `i`. Now the total of positions `a` to `b - 1` is just `prefix[b] - prefix[a]`: two lookups and a subtraction, O(1), however long the range. Minutes 1 to 3 (positions 1, 2, 3): `prefix[4] - prefix[1] = 6 - 2 = 4`. Check: 0 + 1 + 3 = 4.

In NumPy: `np.concatenate([[0.0], np.cumsum(counts)])`. `cumsum` is "cumulative sum".

## Putting it together: reading `_rolling`

Now the payoff. Here is the function that computes every rolling-window feature for training:

```python file=src/fraud/features.py
def _rolling(keys: np.ndarray, ts: np.ndarray, amount: np.ndarray, window: Window) -> tuple[np.ndarray, np.ndarray]:
    """Vectorised point-in-time window count and sum per key.

    Builds a bucket table sorted by (key, bucket), then answers every event with two
    binary searches against prefix sums. O(n log n), no Python loop over rows.
    """
    b = window.bucket_seconds
    bucket = np.floor(ts / b).astype(np.int64)
    base = bucket.min()
    rel = bucket - base
    span = int(rel.max()) + window.seconds // b + 3
    comp = keys.astype(np.int64) * span + rel

    table = pd.DataFrame({"comp": comp, "amount": amount}).groupby("comp", sort=True)["amount"].agg(["count", "sum"])
    t_comp = table.index.to_numpy()
    c_cum = np.concatenate([[0.0], np.cumsum(table["count"].to_numpy(dtype=np.float64))])
    s_cum = np.concatenate([[0.0], np.cumsum(table["sum"].to_numpy(dtype=np.float64))])

    hi = np.floor(ts / b).astype(np.int64) - 1 - base
    lo = np.ceil((ts - window.seconds) / b).astype(np.int64) - base
    k = keys.astype(np.int64) * span
    i_hi = np.searchsorted(t_comp, k + hi, side="right")
    i_lo = np.searchsorted(t_comp, k + lo, side="left")
    i_lo = np.minimum(i_lo, i_hi)
    return c_cum[i_hi] - c_cum[i_lo], s_cum[i_hi] - s_cum[i_lo]
```

It looks dense. Take it one idea at a time.

**Step 1: put every event in a time bucket.** For the 1-hour window, buckets are 60 seconds wide. `np.floor(ts / 60)` turns a timestamp into a minute number. Subtracting the smallest (`base`) makes the numbers start at 0, which keeps them small.

**Step 2: one sortable number per (account, bucket).** `keys` are integer account ids (from `pd.factorize` in `offline_features`, which turns each distinct account name into 0, 1, 2...). The **composite key** `comp = key * span + rel` packs two numbers into one, like writing a date as `20250101`: account 3, minute 17 becomes `3 * span + 17`. Sorting composite keys sorts by account first, then by bucket. All of account 3's buckets sit together, in time order.

**Step 3: aggregate per bucket, sorted.** `groupby("comp", sort=True).agg(["count", "sum"])` collapses events into one row per (account, minute) with its count and total amount. That is the same data Spark writes to Redis (Chapter 11); here it is built offline in one shot.

**Step 4: prefix sums.** `c_cum` and `s_cum` are running totals of counts and amounts across this sorted table, with a zero in front.

**Step 5: two binary searches per event.** For an event at time `ts`, the visible buckets go from `lo` (the first bucket that starts inside the window) to `hi` (the last bucket that has **closed** before the event, hence the `- 1`). Shift both by the account's offset `k = key * span`, and binary-search the sorted table: `i_hi` is just after the last visible bucket, `i_lo` is at the first. All events are searched at once, in one vectorised call.

**Step 6: subtract.** `c_cum[i_hi] - c_cum[i_lo]` is the number of payments in exactly those buckets. Same for the sums. Done, for every event, with no Python loop.

The simulation walks through this for a tiny example. Move the event time and watch which buckets count, and how two binary searches and one subtraction produce the answer.

[[sim:rolling]]

:::deep Why `span` has padding
`span = max(rel) + window.seconds // b + 3`. Why not just `max(rel) + 1`? Because `lo` can be *negative*: an event in the first minute of the data asks for buckets up to an hour before the earliest bucket. If `span` were too small, `k + lo` for account 3 could fall inside account 2's range of composite keys, and the binary search would count account 2's payments for account 3. Adding a full window's worth of buckets (plus a little safety margin) guarantees each account's searchable range never overlaps its neighbour's. `np.minimum(i_lo, i_hi)` handles the remaining edge case where an event has no visible buckets at all, so the subtraction gives 0 instead of a negative number.
:::

**Complexity.** Sorting and grouping is O(n log n). Prefix sums are O(n). The searches are O(n log n) in total (n events, log n each). Overall O(n log n), compared with O(n × history) for the naive scan. On the platform's one million rows, that is the difference between about a second and a long lunch.

## Other structures in the platform

You have met the main ones. A few more appear, and it helps to name them:

| Structure | Where | Why |
|---|---|---|
| Append-only log | Kafka topics | writes are O(1) appends; readers keep their own position (offset) |
| Queue | the producer's send buffer, the bridge's batches | smooth out bursts between producer and consumer |
| Time buckets | Redis hashes `f:orig:C42:m` | turn "sum over the last hour" into "add up 60 small numbers" |
| Tree | each LightGBM tree (Chapter 15) | a prediction is a walk from root to leaf: O(depth) |
| Histogram | Prometheus latency buckets (Chapter 22) | count values into ranges so percentiles can be estimated cheaply |

## How to keep practising

DSA is a skill like any other: a little practice regularly beats cramming. Two suggestions that fit this book: solve problems on arrays, hashing, sorting, binary search and prefix sums first, because those are the ones this platform uses; and after each problem, ask "where would this show up in a data pipeline?". The videos below are good companions.

## Summary

- Big-O describes how work grows with input size; O(n²) on a million rows is hopeless, O(n log n) is fine.
- Lists are fast by position, slow to search. Dicts and sets are hash tables: O(1) average lookup by key; keys must be immutable.
- Sorting (O(n log n)) unlocks binary search (O(log n)). `np.searchsorted` does many binary searches at once.
- Prefix sums answer "total of a range" in O(1) after O(n) preparation.
- `_rolling` combines composite keys, sorting, prefix sums and binary search to compute point-in-time window features for all events in O(n log n).

## Watch

[[video:g2o22C3CRfU|Big-O Notation in 100 Seconds|Fireship|English|2 min]]
[[video:sfWyugl4JWA|Introduction to Hash Tables and Dictionaries|CS Dojo|English|10 min]]
[[video:RBSGKlAvoiM|Data Structures Easy to Advanced Course|freeCodeCamp.org|English|8 h]]
[[video:Kb3KOTQfjew|Binary Search Problems on Answers (L3)|CodeBeyond, by Raj (Striver)|Hindi and English|medium]]

## Certification

There is no widely recognised certificate for DSA; your evidence is solved problems and code you can explain. A good public signal is a set of solved problems on a platform like LeetCode, organised by the topics above, plus this platform's `_rolling` function explained in your own words in an interview.

## Exercises

:::exercise Estimate the cost
A naive feature loop does, for each of n transactions, a scan over all earlier transactions of the same account. If accounts have on average h transactions in the data, what is the cost in Big-O? With n = 1,000,000 and h = 50, roughly how many steps is that?
???
O(n × h): each of n events scans about h events (more precisely, half the history on average, but constants are dropped). With n = 1,000,000 and h = 50, about 50 million steps, or 25 million counting the half. That is feasible in NumPy, but in a Python loop at about 10 million simple steps a second it takes seconds to minutes, and it gets much worse for busy accounts (merchants with thousands of payments), where h is large. `_rolling` is O(n log n) regardless of how busy accounts are.
:::

:::exercise Prefix sums by hand
Per-minute amounts are `[100, 0, 250, 50, 0, 400]`. Build the prefix-sum array (with the leading zero), then use it to compute the total for minutes 2 to 4 inclusive.
???
Prefix sums: `[0, 100, 100, 350, 400, 400, 800]`. Minutes 2 to 4 means positions 2, 3, 4, so `prefix[5] - prefix[2] = 400 - 100 = 300`. Check: 250 + 50 + 0 = 300.
:::

:::exercise searchsorted sides
`t = np.array([10, 20, 20, 30, 40])`. What do `np.searchsorted(t, 20, "left")`, `np.searchsorted(t, 20, "right")` and `np.searchsorted(t, 25, "left")` return? How many items are between 20 and 30 inclusive?
???
`1`, `3` and `3`. Items in [20, 30]: `searchsorted(t, 30, "right") - searchsorted(t, 20, "left") = 4 - 1 = 3` (the values 20, 20, 30).
:::

:::exercise Composite keys
With `span = 1000`, what composite key does account 7, relative bucket 42 get? Which account and bucket does composite key 3017 decode to? Why must `span` be larger than any bucket number you will ever search for?
???
`7 * 1000 + 42 = 7042`. 3017 decodes to account `3017 // 1000 = 3`, bucket `3017 % 1000 = 17`. If a searched bucket number could reach or exceed `span` (or go below zero by enough), the composite key would land in the neighbouring account's range, and counts would mix accounts. That is exactly what the padding in `span` prevents.
:::

:::exercise Pick the structure
The bridge wants to skip any `tx_id` it has already scored in the last minute (to avoid double-scoring after a Kafka redelivery). Which Python structure would you use to remember recent ids, and what is the cost of each check? What extra problem do you need to solve so memory does not grow forever?
???
A `set` of recent `tx_id`s: each membership check and insert is O(1) on average. Because the set would otherwise grow forever, you need expiry: for example, keep one set per minute in a small `dict` from minute to set, and drop sets older than a minute; or use a `collections.OrderedDict` as a bounded cache. In production you would often push this into Redis with a TTL (`SET tx_id 1 NX EX 60`), which also works across several bridge instances.
:::
