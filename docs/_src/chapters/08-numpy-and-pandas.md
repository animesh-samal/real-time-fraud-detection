---
title: NumPy and pandas
part: 1
subtitle: Thinking in whole columns instead of single rows
minutes: 55
learn: explain why vectorised NumPy code is 10 to 100 times faster than Python loops; use arrays, dtypes, boolean masks, `np.where` and random generators; use pandas Series and DataFrames to load, sort, group and reshape data; read the synthetic data generator in paysim.py and understand how it fakes realistic fraud
---

## The problem with loops

Python is a wonderful language and a slow calculator. Each time a Python loop adds two numbers, the interpreter checks types, looks up methods and allocates objects. That overhead is tiny for one number and enormous for a million.

**NumPy** solves this by storing numbers in compact, typed arrays and doing the arithmetic in compiled C code. You write one line, `amount * 2`, and NumPy loops a million times at machine speed. This style is called **vectorisation**: operate on whole columns at once. **pandas** builds on NumPy to give you labelled tables, the DataFrame, with tools for loading, cleaning, grouping and joining data.

The platform uses both everywhere: to generate one million synthetic transactions in a few seconds, to compute training features, and to turn a single transaction into a feature vector for the model.

## A little history

NumPy grew out of earlier projects (Numeric, Numarray) and was unified by Travis Oliphant in 2005–2006. Its array became the common language of scientific Python: SciPy, scikit-learn, pandas, matplotlib and LightGBM's Python package all speak it. pandas was created by Wes McKinney at a hedge fund, AQR, starting in 2008, because he wanted R-style data frames in Python for financial data. Its name comes from "panel data", an econometrics term.

## NumPy arrays

```python
import numpy as np

amount = np.array([181.0, 25.5, 9839.6, 0.0])
amount.dtype        # dtype('float64'): every item is a 64-bit float
amount.shape        # (4,): one dimension, four items
amount * 2          # array([  362. ,    51. , 19679.2,     0. ])
amount.sum(), amount.mean(), amount.max()
```

An array has one **dtype** for all its items: `float64`, `int64`, `int8`, `bool`, and so on. That is what makes it compact and fast. The platform is deliberate about dtypes: `is_fraud` is stored as `int8` (one byte per row instead of eight), and feature vectors are `float64` because that is what LightGBM expects.

Operations between arrays work **element by element**:

```python
old = np.array([181.0, 100.0, 9839.6])
amt = np.array([181.0, 25.5, 500.0])
old - amt                 # array([   0. ,   74.5, 9339.6])
```

and a single number combines with every element, a rule called **broadcasting**:

```python
np.log1p(amt)             # log(1 + x) of every element
amt > 100                 # array([ True, False,  True])
```

### Boolean masks

A comparison produces an array of `True`/`False`, a **mask**. Masks can filter, count and combine:

```python
is_big = amt > 100
amt[is_big]               # only the big amounts
is_big.sum()              # how many: True counts as 1
(old > 0) & (amt >= old)  # element-wise AND: use &, |, ~ (not 'and', 'or', 'not')
```

That last line is exactly the `drains_account` feature from `features.py`:

```python file=src/fraud/features.py
out["drains_account"] = ((obo > 0) & (amount >= obo)).astype(np.float64)
```

"The sender had money, and the payment took all of it." `.astype(np.float64)` turns `True`/`False` into `1.0`/`0.0`, because models need numbers.

:::warn & not and, and use parentheses
`(old > 0) and (amt >= old)` raises an error on arrays ("the truth value of an array is ambiguous"). Use `&`. And because `&` binds more tightly than `>`, always wrap each comparison in parentheses: `(a > 0) & (b > 1)`.
:::

### np.where: vectorised if/else

`np.where(condition, if_true, if_false)` picks element by element:

```python file=src/fraud/paysim.py
new_bo = np.where(is_credit, old_bo + amount, np.maximum(old_bo - amount, 0.0))
```

"For cash-in transactions, the new balance is the old plus the amount; for everything else, the old minus the amount, but never below zero." One line, a million rows, no loop. `np.maximum` (element-wise max of two arrays) is not the same as `np.max` (the single largest value in one array).

Try these operations on a tiny table of transactions:

[[sim:numpy]]

### Random numbers, reproducibly

The data generator draws millions of random numbers. It uses NumPy's modern random API:

```python file=src/fraud/paysim.py
rng = np.random.default_rng(seed)
types = rng.choice(list(TYPE_P), size=n_legit, p=np.array(list(TYPE_P.values())) / sum(TYPE_P.values()))
amount: np.ndarray = np.asarray(np.round(np.exp(rng.normal(mu, 1.0)), 2))
activity = rng.pareto(1.5, n_customers) + 1
```

- `default_rng(seed)` creates a **generator** with a seed. The same seed always produces the same sequence, so the same data, so the same model. Reproducibility is a core MLOps value (Chapter 16).
- `rng.choice(options, size=n, p=probabilities)` draws `n` items with given probabilities: 35.2% CASH_OUT, 33.8% PAYMENT, and so on, matching published PaySim statistics.
- `np.exp(rng.normal(mu, 1.0))` draws from a **log-normal** distribution: most amounts are modest, a few are huge. Real money behaves like that.
- `rng.pareto(1.5, ...)` draws from a heavy-tailed **Pareto** distribution, used here to make a few customers very active and most quiet, which is also how real customers behave.

:::python Why log transforms appear everywhere
Money amounts span orders of magnitude: 10, 1,000, 1,000,000. On a log scale those become 2.3, 6.9, 13.8: evenly spaced. Many models and plots behave better on that scale. `np.log1p(x)` computes log(1 + x), which is safe at zero (log(0) is minus infinity). The feature `log_amount` is exactly that.
:::

## pandas: tables with labels

A pandas **DataFrame** is a table: rows with an **index** (labels), columns with names, each column a NumPy array (a **Series**) with its own dtype.

```python
import pandas as pd
from fraud import paysim

df = paysim.generate(20_000, seed=1)
df.shape                # (rows, columns)
df.head()               # first five rows
df.dtypes               # the type of each column
df["amount"].describe() # count, mean, std, min, quartiles, max
df["type"].value_counts()
df["is_fraud"].mean()   # the fraud rate, because the mean of 0/1 values is the share of 1s
```

:::try Explore the data like a data scientist
Start `ipython` in your virtual environment and run the lines above. Then ask your own questions:

```python
df[df["is_fraud"] == 1]["type"].value_counts()          # which types does fraud use?
df.groupby("type")["amount"].median()                   # typical amount per type
df.groupby("is_fraud")["amount"].median()               # fraud amounts vs normal
(df["new_balance_orig"] == 0).groupby(df["is_fraud"]).mean()   # how often the sender ends at zero
```

You will find that fraud is almost entirely TRANSFER and CASH_OUT, and that fraudulent payments often empty the account. You have just done the exploratory analysis that justifies features like `type_code` and `drains_account`.
:::

### The operations the platform uses

**Selecting.** `df["amount"]` is one column (a Series). `df[["amount", "type"]]` is a smaller DataFrame. `df[mask]` keeps rows where the mask is true. `df.iloc[5]` is the sixth row by position; `df.loc[label]` by index label.

**Loading and renaming.** The loader for the real PaySim CSV:

```python file=src/fraud/paysim.py
def load_paysim(path: str | Path, seed: int = 7) -> pd.DataFrame:
    df = pd.read_csv(path).rename(columns=PAYSIM_RENAME)
    rng = np.random.default_rng(seed)
    df["ts"] = BASE_TS + (df["step"].to_numpy() - 1) * 3600 + rng.uniform(0, 3600, len(df))
    return _finalise(df)
```

`rename(columns={...})` maps PaySim's names (`nameOrig`, `oldbalanceOrg`) to the project's consistent snake_case names. The public dataset only says which **hour** ("step") a transaction happened in, so the loader spreads each hour's transactions randomly across its 3,600 seconds to get realistic timestamps.

**Sorting and resetting the index.**

```python file=src/fraud/paysim.py
df = df.sort_values("ts", kind="stable").reset_index(drop=True)
df["tx_id"] = [f"tx{i:09d}" for i in range(len(df))]
```

After sorting, the index labels are jumbled; `reset_index(drop=True)` renumbers rows 0, 1, 2... and throws the old labels away. Transaction ids are then assigned in time order.

**Mapping and filling.**

```python file=src/fraud/features.py
out["type_code"] = df["type"].map(TX_TYPE_CODE).fillna(-1).astype(np.float64).to_numpy()
```

`.map(dict)` replaces each value through a dictionary ("TRANSFER" becomes 1). Unknown types become `NaN` ("not a number", pandas' missing value), which `.fillna(-1)` replaces with -1, matching the online code's `TX_TYPE_CODE.get(tx["type"], -1)`. Training and serving must treat unknowns identically.

**Factorising.** `pd.factorize(df["name_orig"])[0]` turns account names into integer codes 0, 1, 2... in order of first appearance. `_rolling` (Chapter 7) needs integers for its composite keys.

**Grouping and aggregating.** "Split, apply, combine": split rows into groups, compute something per group, combine the results.

```python
df.groupby("type")["amount"].agg(["count", "sum", "mean"])
```

`_rolling` uses exactly this to build its bucket table: `groupby("comp", sort=True)["amount"].agg(["count", "sum"])`.

**Converting.** `.to_numpy()` gives the underlying array (fast for maths). `.to_dict("records")` turns the table into a list of dicts, one per row, which the producer uses so it can send each row as a JSON message.

**Concatenating.** `pd.concat([legit, fraud], ignore_index=True)` stacks two tables with the same columns on top of each other, renumbering the index.

### Parquet versus CSV

`df.to_parquet("data/transactions.parquet")` writes **Parquet**, a columnar binary format. Compared with CSV it is much smaller (it compresses each column), much faster to read, and it keeps dtypes (a CSV loses the fact that `is_fraud` was `int8`). The generator writes Parquet by default; the loader reads either. Parquet is the standard file format of data engineering, and the one Spark and Databricks use underneath Delta Lake.

## Reading the generator: how to fake fraud

`paysim.generate` is a good example of thinking in columns. It builds the legitimate traffic as whole arrays, then adds fraud stories. Here is the shape of it:

1. **Legitimate traffic, vectorised.** Draw a type for every legitimate row at once, an hour weighted towards the afternoon (`_hourly_profile`, a bell curve peaking at 13:00), an amount from a log-normal per type, a sender from a Pareto-weighted customer list, balances, and receivers (merchants for payments, customers otherwise).
2. **Noise on purpose.** A quarter of balances are replaced with 0 (`noisy`), because the real PaySim data has many inconsistent balances. And 8% of legitimate transfers *drain the account*, because real people sometimes move all their money too. Without this noise, the model would learn a trivial rule and the problem would be unrealistically easy.
3. **Fraud stories, in a loop.** Each fraud case picks a victim and a **mule** account, drains some or all of the victim's balance in one to four transfers a few minutes apart, then (80% of the time) the mule cashes out. This is the "account takeover, transfer then cash-out" pattern that PaySim models.
4. **Combine and finalise.** Concatenate, drop anything that falls after the simulated month, sort by time, assign ids.

The fraud part uses a Python loop, because each case is a small story with sequential steps. That is fine: fraud is 0.15% of rows, so the loop runs about 1,500 times for a million rows. Vectorise the bulk; loop over the rare. That is a good rule of thumb.

:::python rng.dirichlet: splitting money randomly
`chunks = rng.dirichlet(np.ones(n_transfers)) * to_move` splits an amount into `n_transfers` random parts that add up exactly to the total. A Dirichlet draw returns positive numbers that sum to 1; multiplying by the amount scales them. It is a neat trick for "split this randomly".
:::

## Performance habits

- Never loop over DataFrame rows with `for i in range(len(df))` or `iterrows()` for maths. Express it as column operations.
- Convert to NumPy with `.to_numpy()` inside hot functions; it avoids pandas' indexing overhead. `offline_features` does this at the top.
- Pick small dtypes when memory matters (`int8` for flags).
- Measure before optimising: `%timeit` in IPython.

## Summary

- NumPy arrays hold one dtype and do maths in compiled code; vectorised expressions replace loops.
- Masks with `&`, `|`, `~` filter and build features; `np.where` is a vectorised if/else.
- Seeded random generators make synthetic data, and therefore models, reproducible.
- pandas DataFrames add labels and the operations of data work: read, rename, sort, map, group, concatenate, convert.
- Parquet is the efficient, typed file format of data engineering.
- `paysim.generate` vectorises the common case, loops over the rare fraud stories, and adds noise to keep the problem honest.

## Watch

[[video:GB9ByFAIAH4|Complete Python NumPy Tutorial|Keith Galli|English|1 h]]
[[video:ZyhVh-qRZPA|Python Pandas Tutorial (Part 1): Getting Started with Data Analysis|Corey Schafer|English|25 min]]

## Certification

There is no dominant NumPy or pandas certificate. These skills are tested inside data certifications instead, for example the [Databricks Certified Data Engineer Associate](https://www.databricks.com/learn/certification/data-engineer-associate) (Chapter 24) and the ML certifications in Chapter 16.

## Exercises

:::exercise Vectorise it
Rewrite this loop as one NumPy expression:

```python
errors = []
for o, a, n in zip(old_balance, amount, new_balance):
    errors.append(o - a - n)
```
???
`errors = old_balance - amount - new_balance`, with all three as NumPy arrays. That is exactly `orig_balance_error` in `offline_features`: `obo - amount - nbo`. In a consistent ledger it would be 0; PaySim's inconsistencies make it an informative feature.
:::

:::exercise Masks
Given arrays `type_` (strings) and `amount`, write an expression that counts transfers over 100,000.
???
`((type_ == "TRANSFER") & (amount > 100_000)).sum()`. Comparing a string array with `"TRANSFER"` gives a boolean mask; `&` combines masks; `.sum()` counts the `True` values.
:::

:::exercise Group it
Using `df` from `paysim.generate(50_000)`, write one pandas expression that gives the fraud rate for each transaction type. Which types have a non-zero rate?
???
`df.groupby("type")["is_fraud"].mean()`. In this generator fraud uses TRANSFER (mostly), CASH_OUT (the mule's cash-out) and, rarely, PAYMENT (the "quiet takeover" case). CASH_IN and DEBIT have a rate of zero.
:::

:::exercise Same seed, same data
Run `paysim.generate(1000, seed=5)` twice and compare with `df1.equals(df2)`. Then try `seed=6`. Why does the training pipeline care?
???
With the same seed, `equals` is `True`: the generator is deterministic. A different seed gives different data. The pipeline cares because reproducibility lets you re-run training months later and get the same model, and lets CI compare a new model against an old one on identical data. When results change, you want it to be because the code changed, not the dice.
:::

:::exercise Parquet or CSV?
Generate 200,000 rows and save them both as `data/t.parquet` and `data/t.csv`. Compare file sizes with `ls -lh data/` and read times with `%timeit pd.read_parquet(...)` versus `%timeit pd.read_csv(...)`. Then check `pd.read_csv("data/t.csv").dtypes["is_fraud"]`. What changed?
???
The Parquet file is typically several times smaller and reads several times faster. The CSV round trip turns `is_fraud` from `int8` into `int64`, because CSV stores only text and pandas guesses types when reading. Parquet stores the schema with the data, so types survive.
:::
