---
title: "Python, Part 1: The Language Core"
part: 1
subtitle: Every basic construct in this codebase, explained where it appears
minutes: 60
learn: set up a clean Python environment and install the project; understand names, values and the four core containers (list, tuple, dict, set); write functions with defaults, keyword arguments, *args and **kwargs; read comprehensions, f-strings, unpacking, slicing and exceptions in the platform's code; know what `if __name__ == "__main__"` and `python -m` do
---

## Reading versus writing

You can probably *read* Python already: it was designed to look like pseudocode. Writing it without help is different. You have to know which construct to reach for, and what each piece of punctuation really does. This chapter and the next go through every Python feature used in the platform, in the order you are likely to need it, always with the real code next to the explanation.

Run every snippet. Reading code teaches you to recognise it; typing it teaches you to write it.

## A short history

Guido van Rossum started Python as a holiday project in December 1989 and released it in 1991. He named it after the comedy group Monty Python, not the snake. Python's guiding philosophy, which you can read by typing `import this` in a Python shell, includes lines like *"Readability counts"* and *"There should be one, and preferably only one, obvious way to do it."* Python 3, released in 2008, cleaned up the language; this project requires Python 3.12 or newer (see `requires-python` in `pyproject.toml`).

Python became the language of data and machine learning because of its libraries: NumPy, pandas, scikit-learn, LightGBM, PySpark, FastAPI. The language is slow on its own, but those libraries run their heavy work in fast compiled code. Python is the glue, and it is very good glue.

## Set up your environment

Every Python project should have its own **virtual environment**: a private folder of installed packages, so projects with different version needs do not fight.

```bash
cd real-time-fraud-detection
python3 -m venv .venv               # create the environment in .venv/
source .venv/bin/activate           # activate it (Windows PowerShell: .venv\Scripts\Activate.ps1)
pip install -e ".[serving,training,producer,dev]"
pytest -q                           # run the tests; they should pass
```

The `pip install -e ".[serving,training,producer,dev]"` line deserves a careful read:

- `.` means "the project in this directory", described by `pyproject.toml`.
- `-e` means **editable**: instead of copying the code into the environment, pip links to your working copy, so edits take effect immediately.
- `[serving,training,producer,dev]` selects **extras**, optional groups of dependencies defined in `pyproject.toml`. The scoring service only needs `serving`; the trainer only needs `training`. Docker images install only the extra they need, which keeps them smaller.

```toml file=pyproject.toml
[project.optional-dependencies]
serving = [
  "fastapi==0.166.0",
  "uvicorn[standard]==0.56.0",
  "redis[hiredis]==8.2.0",
  "lightgbm==4.7.0",
  ...
]
```

`==` pins an exact version. Pinning means the code that passed tests today installs identically next month.

:::try The interactive shell
Type `python3` (or better, `pip install ipython` then `ipython`) to get a **REPL**: Read, Evaluate, Print, Loop. Type an expression, see its value immediately. Try:

```python
from fraud.features import FEATURE_NAMES, WINDOWS
len(FEATURE_NAMES)
FEATURE_NAMES[:3]
WINDOWS[0]
WINDOWS[0].seconds / 60
```

The REPL is the fastest way to learn what something does. Use it constantly.
:::

## Names and values

In Python, a variable is a **name** attached to a **value** (an object). Assignment never copies; it attaches another name.

```python
a = [1, 2, 3]
b = a          # b is a second name for the SAME list
b.append(4)
print(a)       # [1, 2, 3, 4], because a and b are the same object
```

This surprises everyone once. It matters in our producer, which deliberately builds a *new* dictionary rather than modifying the original record (more on `{**rec}` below).

Every value has a **type**: `int` (whole numbers, unlimited size), `float` (decimals, about 15 significant digits), `str` (text), `bool` (`True`/`False`), `None` (the absence of a value), and the containers below. `type(x)` tells you the type.

Some types are **mutable** (can change in place: `list`, `dict`, `set`) and some are **immutable** (`int`, `float`, `str`, `tuple`, `frozenset`). Immutability is a safety feature: nobody can change an immutable value behind your back.

:::python Numbers with underscores
`BASE_TS = 1_735_689_600` in `paysim.py` is just the integer 1735689600. Python ignores underscores in number literals so you can group digits like commas. That number is a **Unix timestamp**: seconds since 1 January 1970 UTC. 1,735,689,600 seconds after that moment is 1 January 2025.
:::

## The four containers

Nearly all data in Python lives in four built-in containers. Choosing the right one is half of writing good code.

| Container | Looks like | Ordered | Mutable | Lookup by | Use it for |
|---|---|---|---|---|---|
| `list` | `[1, 2, 3]` | yes | yes | position, `x[0]` | a sequence that grows |
| `tuple` | `(1, 2, 3)` | yes | no | position | a fixed group of values; dict keys |
| `dict` | `{"a": 1}` | insertion order | yes | key, `x["a"]` | looking things up by name |
| `set` | `{1, 2, 3}` | no | yes | membership, `x in s` | uniqueness, fast "is it in there?" |

Here they are in the platform.

**Tuples** for fixed constants:

```python file=src/fraud/features.py
TX_TYPES = ("PAYMENT", "TRANSFER", "CASH_OUT", "DEBIT", "CASH_IN")
ROLES = ("orig", "dest")
```

A tuple says "this is a fixed collection; do not modify it". Because tuples are immutable, they can also be dictionary keys, which the feature store uses: `bucket_values[("orig", "1h")]`.

**Lists** for sequences built up over time:

```python file=src/fraud/features.py
EVENT_FEATURES = [
    "amount",
    "log_amount",
    "type_code",
    ...
]
FEATURE_NAMES = EVENT_FEATURES + ROLLING_FEATURES + DERIVED_FEATURES
```

`+` on lists creates a new, longer list. The *order* of `FEATURE_NAMES` matters: the model receives features as a row of numbers in exactly this order.

**Dicts** for lookup by name:

```python file=src/fraud/paysim.py
TYPE_P = {"CASH_OUT": 0.352, "PAYMENT": 0.338, "CASH_IN": 0.22, "TRANSFER": 0.0838, "DEBIT": 0.0062}
```

`TYPE_P["TRANSFER"]` is `0.0838`, the fraction of PaySim transactions that are transfers. Dicts are the workhorse of Python; Chapter 7 explains why looking up a key is so fast regardless of size.

**Sets** for "have I seen this?":

```python file=src/fraud/serving/models.py
self._published: set[tuple[str, str]] = set()
...
for role, version in self._published - current:
    MODEL_INFO.labels(role=role, version=version).set(0)
```

`self._published - current` is **set difference**: the (role, version) pairs that were published before but are not loaded any more. Those get their metric set to 0. Sets support `|` (union), `&` (intersection) and `-` (difference), just like in maths.

:::python Useful operations to know cold
```python
xs = [3, 1, 2]
len(xs)            # 3
xs.append(5)       # add to the end
xs[0], xs[-1]      # first and last item: negative indices count from the end
xs[1:3]            # a slice: items at positions 1 and 2 (the end is excluded)
sorted(xs)         # a new sorted list; xs.sort() sorts in place
3 in xs            # membership test

d = {"cnt": 2}
d["sum"] = 181.0           # add or replace a key
d.get("avg", 0.0)          # read with a default instead of an error
d.items()                  # (key, value) pairs, for looping
list(d)                    # the keys
```
:::

## Control flow

```python file=src/fraud/features.py
def parse_bucket(value) -> tuple[float, float]:
    if value is None:
        return 0.0, 0.0
    if isinstance(value, bytes):
        value = value.decode()
    cnt, total = value.split(":")
    return float(cnt), float(total)
```

This small function shows most of Python's control flow:

- `if value is None:` uses `is`, not `==`, to check for `None`. `is` asks "is this the very same object?", and there is only one `None`.
- `isinstance(value, bytes)` checks a type. Redis can return `bytes` (raw binary) or `str` (decoded text) depending on client settings, so the function accepts both.
- `value.split(":")` turns `"3:542.50"` into `["3", "542.50"]`.
- `cnt, total = ...` is **unpacking**: assign the two items of the list to two names at once. If the list had three items, Python would raise an error, which is a useful safety check.
- `return 0.0, 0.0` returns a tuple; the parentheses are optional.

Loops come in two flavours. `for` walks over any **iterable** (list, tuple, dict, string, file, range...); `while` repeats while a condition holds:

```python file=src/fraud/features.py
def window_aggregates(values):
    cnt = total = 0.0
    for v in values:
        c, s = parse_bucket(v)
        cnt += c
        total += s
    return cnt, total
```

`cnt = total = 0.0` attaches both names to `0.0`. `cnt += c` is short for `cnt = cnt + c`.

Two built-ins make loops more expressive:

```python
for i, rec in enumerate(records):   # i = 0, 1, 2... alongside each item
    ...
for name, value in zip(names, values, strict=True):   # walk two lists in step
    ...
```

`zip(..., strict=True)` raises an error if the lists have different lengths, instead of silently stopping at the shorter one. The feature store uses it: `dict(zip(plan, results, strict=True))` pairs each planned Redis read with its result, and would fail loudly if the counts ever disagreed.

:::python range
`range(lo, hi)` produces the integers `lo, lo+1, ..., hi-1`: the end is excluded, like slices. `bucket_range` in `features.py` returns `range(lo, hi + 1)` precisely so that `hi` *is* included. A `range` does not build a list in memory; it generates numbers on demand.
:::

## Functions

A function packages a computation under a name. Python's function syntax has more power than it first appears.

```python file=src/fraud/paysim.py
def generate(n: int = 1_000_000, n_steps: int = 744, fraud_rate: float = 0.0015, seed: int = 42) -> pd.DataFrame:
```

- Each parameter has a **default value**. `generate()` produces one million rows; `generate(60_000, n_steps=72, fraud_rate=0.01, seed=3)` overrides some (this exact call is in `tests/conftest.py`).
- Arguments can be passed by position (`60_000`) or by **keyword** (`seed=3`). Keywords make calls readable and order-independent; prefer them for anything beyond the first argument.
- `n: int` and `-> pd.DataFrame` are **type hints** (Chapter 6). Python does not enforce them at runtime; they document intent and let tools catch mistakes.

:::warn The mutable default trap
Never use a mutable value as a default: `def f(xs=[]):` creates *one* list when the function is defined and reuses it on every call, so items pile up across calls. Use `def f(xs=None):` and inside, `if xs is None: xs = []`.
:::

### *args and **kwargs: collecting and spreading

`*` and `**` collect extra arguments into a tuple and dict, or spread a tuple or dict out into arguments. You see them everywhere:

```python file=src/fraud/training/train.py
params = dict(
    objective="binary",
    metric="average_precision",
    verbosity=-1,
    seed=seed,
    **PROFILES[profile],
)
```

`PROFILES[profile]` is a dict like `{"num_leaves": 31, "learning_rate": 0.05, ...}`. Writing `**PROFILES[profile]` inside the call spreads its key-value pairs as if you had typed `num_leaves=31, learning_rate=0.05, ...` by hand. The result is one dict holding the fixed settings plus the profile's settings.

The same trick merges dictionaries:

```python file=src/fraud/producer.py
rec = {**rec, "tx_id": f"{rec['tx_id']}-{epoch}"}
```

This builds a **new** dict containing everything from `rec`, then overrides `tx_id`. Later keys win. Because it is a new dict, the original record in `records` is untouched, so the next replay pass starts from clean data. Remember the "names and values" lesson: writing `rec["tx_id"] = ...` would have modified the shared original.

### Small functions: lambda

`lambda x: x * 2` is a tiny anonymous function, useful where a function is needed for one line. You will see it in sorting (`sorted(rows, key=lambda r: r["ts"])`) and in the JavaScript of this book's simulations. In the platform's Python, named functions are preferred because they are easier to test and read.

## Comprehensions

A **comprehension** builds a container from a loop in one expression. They are the most "Pythonic" construct and appear throughout the codebase.

```python file=src/fraud/features.py
ROLLING_FEATURES = [f"{role}_{stat}_{w.name}" for role in ROLES for w in WINDOWS for stat in ("cnt", "sum")]
```

Read it as nested loops, outer to inner, left to right:

```python
ROLLING_FEATURES = []
for role in ROLES:                    # "orig", "dest"
    for w in WINDOWS:                 # 1h, 24h
        for stat in ("cnt", "sum"):
            ROLLING_FEATURES.append(f"{role}_{stat}_{w.name}")
```

2 roles × 2 windows × 2 stats = 8 names: `orig_cnt_1h`, `orig_sum_1h`, `orig_cnt_24h`, and so on.

Comprehensions can filter with `if`, and come in dict and set flavours too:

```python file=src/fraud/serving/consumer.py
return [r for r in await asyncio.gather(*(one(e) for e in events)) if r is not None]
```

```python file=src/fraud/features.py
TX_TYPE_CODE = {name: i for i, name in enumerate(TX_TYPES)}
# {"PAYMENT": 0, "TRANSFER": 1, "CASH_OUT": 2, "DEBIT": 3, "CASH_IN": 4}
```

```python file=src/fraud/streaming/redis_sink.py
FIELD_TTL = {w.granularity: w.seconds + 2 * w.bucket_seconds for w in WINDOWS}
# {"m": 3720, "h": 93600}
```

The second one turns a list of type names into a lookup table from name to number, because models need numbers, not words.

:::python Generator expressions
Replace the square brackets with parentheses and you get a **generator**: it produces items one at a time instead of building the whole list in memory. The Spark job passes one to the Redis writer: `write_buckets(client, ((r.role, r.account, r.bucket, r.cnt, r.total) for r in rows), granularity)`. A partition could hold many thousands of rows; the generator converts each row only when `write_buckets` asks for the next one.
:::

## Strings and f-strings

An **f-string** (formatted string) starts with `f` and evaluates expressions inside `{}`:

```python file=src/fraud/features.py
def redis_key(role: str, account: str, granularity: str) -> str:
    return f"f:{role}:{account}:{granularity}"
```

`redis_key("orig", "C42", "m")` returns `"f:orig:C42:m"`. After a colon inside the braces you can add a **format specification**:

| Code | Example | Result | Where in the repo |
|---|---|---|---|
| `{x:.2f}` | `f"{181.0:.2f}"` | `181.00` | Redis values, `redis_sink.py` |
| `{x:09d}` | `f"tx{42:09d}"` | `tx000000042` | transaction ids, `paysim.py` |
| `{x:,}` | `f"{1000000:,}"` | `1,000,000` | log messages, `paysim.py` |
| `{x:.4%}` | `f"{0.0015:.4%}"` | `0.1500%` | fraud rate printout, `paysim.py` |
| `{x:.0%}` | `f"{0.8:.0%}"` | `80%` | error message, `train.py` |
| `{x:.3f}` | `f"{0.7712:.3f}"` | `0.771` | precision printout, `train.py` |

Other string methods you will meet: `.split(":")`, `.lower()`, `.strip()`, `.startswith("tx")`, `"".join(parts)`, and `.decode()` (bytes to text) / `.encode()` (text to bytes).

## Exceptions: when things go wrong

When an operation fails, Python **raises an exception**, which travels up the call stack until something **catches** it, or the program stops with a traceback.

```python file=src/fraud/serving/app.py
try:
    buckets = await request.app.state.features.fetch(event)
except Exception as exc:
    m.REQUESTS.labels(status="feature_error").inc()
    log.warning("feature fetch failed for %s: %s", tx.tx_id, exc)
    raise HTTPException(503, "feature store unavailable") from exc
```

Read it as: *try* to fetch features; *if anything goes wrong*, count the failure in a metric, log the cause, then raise a different, more meaningful exception that FastAPI turns into an HTTP 503 response. `raise ... from exc` chains the two, so the original cause still appears in tracebacks. The caller sees only "feature store unavailable": error messages sent to clients should not reveal internal hostnames or library details.

The other direction, raising your own:

```python file=src/fraud/serving/models.py
raise FileNotFoundError(f"no LightGBM model file under {root}")
```

:::warn Catch narrowly
`except Exception` catches almost everything. It is right at a boundary like an HTTP handler, where any failure should become an error response instead of a crash. Deep inside logic, catch only the exceptions you expect and can handle (`except mlflow.exceptions.MlflowException:` in `promote.py`), so real bugs are not hidden.
:::

## Modules, imports and running code

Each `.py` file is a **module**; a folder with an `__init__.py` file is a **package**. Our code lives in the package `fraud` (folder `src/fraud/`), with sub-packages `streaming`, `training` and `serving`.

```python file=src/fraud/serving/app.py
import logging                                   # a standard-library module
import numpy as np                               # a third-party module, under a short alias
from fastapi import BackgroundTasks, FastAPI     # specific names from a module
from fraud.features import online_features, to_vector   # our own code
from fraud.serving import metrics as m
```

The import style in this codebase follows a convention: standard library first, then third-party, then local, each group alphabetical. The `ruff` linter checks it automatically (`I` in `select = ["E", "F", "I", "B", "UP"]` in `pyproject.toml`).

Every module that can be run as a program ends like this:

```python file=src/fraud/paysim.py
if __name__ == "__main__":
    main()
```

When Python runs a file directly, it sets the special variable `__name__` to `"__main__"`. When the file is *imported* by another module, `__name__` is the module's name (`"fraud.paysim"`). So this line means: "call `main()` only if I was run as a program, not if I was imported". That is why the tests can `import` `paysim` and call `generate()` without triggering the command-line program.

And `python -m fraud.paysim` means "find the module `fraud.paysim` on the import path and run it as `__main__`". It is how every command in the README starts a program: `python -m fraud.training.train`, `python -m fraud.producer`, `python -m fraud.serving.consumer`.

:::try Run a module two ways
```bash
python -m fraud.paysim --rows 20000 --out data/small.parquet
python -c "from fraud import paysim; df = paysim.generate(5000); print(df.head()); print(df['is_fraud'].mean())"
```

The first runs the module's `main()`. The second imports it and calls a function directly. Same code, two entry points.
:::

## Truthiness and the conditional expression

In an `if`, Python treats empty containers, `0`, `0.0`, `""` and `None` as false, and almost everything else as true:

```python file=src/fraud/serving/consumer.py
if not msgs:
    return 0
```

"If the poll returned no messages, there is nothing to do: return straight away." And a one-line `if`, the **conditional expression**:

```python file=src/fraud/features.py
avg = total / cnt if cnt > 0 else 0.0
```

"Average is total over count if there is at least one transaction, otherwise zero", which avoids dividing by zero.

## Summary

- Use a virtual environment per project; install this one with `pip install -e ".[...]"`.
- Variables are names attached to values; assignment does not copy. Prefer building new dicts (`{**d, "k": v}`) over modifying shared ones.
- list for sequences, tuple for fixed groups and keys, dict for lookup by name, set for membership and uniqueness.
- Functions: defaults, keyword arguments, `*`/`**` to collect and spread. Never a mutable default.
- Comprehensions build containers from loops; generator expressions do it lazily.
- f-strings with format specs produce readable output.
- Exceptions travel up until caught; catch narrowly, convert at boundaries.
- `if __name__ == "__main__"` separates "run as program" from "imported as library"; `python -m` runs a module.

## Watch

[[video:eWRfhZUzrAc|Python for Beginners, Full Course|freeCodeCamp.org|English|4.5 h]]
[[video:ihk_Xglr164|Python Tutorial In Hindi|CodeWithHarry|Hindi|long]]
[[video:sfWyugl4JWA|Introduction to Hash Tables and Dictionaries|CS Dojo|English|10 min]]

## Certification

[[cert:PCEP, Certified Entry-Level Python Programmer|Python Institute|https://pythoninstitute.org/pcep|A gentle, inexpensive first goal that checks exactly the core in this chapter. PCAP is the next level.]]

## Exercises

:::exercise Predict the output
What does this print, and why?

```python
base = {"tx_id": "t1", "amount": 10.0}
copy = base
copy["amount"] = 99.0
new = {**base, "amount": 5.0}
print(base["amount"], copy["amount"], new["amount"])
```
???
`99.0 99.0 5.0`. `copy = base` attaches a second name to the same dict, so changing `copy` changes `base`. `{**base, "amount": 5.0}` builds a brand new dict, so it does not affect the other two.
:::

:::exercise Write a comprehension
Using `ROLES = ("orig", "dest")` and `WINDOWS` names `"1h"` and `"24h"`, write one comprehension that builds the list of the four count feature names only (`orig_cnt_1h`, `orig_cnt_24h`, `dest_cnt_1h`, `dest_cnt_24h`).
???
```python
[f"{role}_cnt_{w}" for role in ("orig", "dest") for w in ("1h", "24h")]
```
With the real objects: `[f"{role}_cnt_{w.name}" for role in ROLES for w in WINDOWS]`.
:::

:::exercise Choose the container
For each need, pick list, tuple, dict or set: (a) the order of features fed to the model, (b) the set of accounts seen in this minute, (c) mapping a transaction type to its numeric code, (d) a Redis read plan entry like ("orig", "1h") used as a key.
???
(a) list (ordered, and the order matters; a tuple also works if it never changes). (b) set (uniqueness, fast membership). (c) dict (lookup by name). (d) tuple (fixed pair, hashable, so it can be a dict key).
:::

:::exercise Format it
Write f-strings that produce: `tx000000007` from `i = 7`; `0.17%` from `rate = 0.0017`; `3:542.50` from `cnt = 3, total = 542.5`.
???
`f"tx{i:09d}"`, `f"{rate:.2%}"`, `f"{cnt}:{total:.2f}"`. The last one is exactly the format `redis_sink.py` writes into Redis (`f"{int(cnt)}:{float(total):.2f}"`).
:::

:::exercise Safe division
`derived_features` computes the average amount over 24 hours. Rewrite `avg = total / cnt if cnt > 0 else 0.0` as a full `if`/`else` block. Then explain what would happen without the check for a brand new account.
???
```python
if cnt > 0:
    avg = total / cnt
else:
    avg = 0.0
```
Without the check, a new account has `cnt == 0.0`, and `total / cnt` raises `ZeroDivisionError`, which would turn every first transaction of every account into an HTTP 500 error.
:::
