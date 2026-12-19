---
title: Decision Trees, Gradient Boosting and LightGBM
part: 3
subtitle: From twenty questions to hundreds of small trees that correct each other's mistakes
minutes: 60
learn: explain how a decision tree chooses its splits; contrast bagging (random forests) with boosting; follow gradient boosting round by round; know what makes LightGBM fast (histograms, leaf-wise growth, GOSS, EFB); read every hyperparameter in PROFILES and the lgb.train call; understand early stopping, categorical features and how the model is saved and served
---

## Why trees for fraud?

Our data is **tabular**: rows and columns of numbers, like a spreadsheet. Deep neural networks rule images, audio and text, but on tabular data, study after study (and nearly every Kaggle competition since 2015) finds that ensembles of decision trees win or tie, while being faster to train, easier to tune, and needing no feature scaling. Banks, payment companies and insurers run gradient-boosted trees for exactly this reason. So do we.

## A single decision tree

A decision tree is a game of twenty questions. Each internal **node** asks a yes/no question about one feature ("is `drains_account` = 1?", "is `amount` > 180,000?"); each **leaf** gives an answer (for us, a fraud score).

:::figure A small fraud tree: each question splits the payments, each leaf holds a score
<svg viewBox="0 0 720 280" width="720">
<g font-family="Inter, sans-serif" font-size="12">
<g stroke="#94a3b8" stroke-width="2" fill="none">
<path d="M360 58 L190 118"/><path d="M360 58 L530 118"/>
<path d="M190 158 L100 218"/><path d="M190 158 L280 218"/>
<path d="M530 158 L440 218"/><path d="M530 158 L620 218"/>
</g>
<rect x="250" y="20" width="220" height="38" rx="10" fill="#d97706"/><text x="360" y="44" text-anchor="middle" fill="#fff" font-weight="700">type is TRANSFER or CASH_OUT?</text>
<rect x="95" y="118" width="190" height="40" rx="10" fill="#fef3c7" stroke="#d97706"/><text x="190" y="143" text-anchor="middle" fill="#78350f" font-weight="700">drains_account = 1?</text>
<rect x="435" y="118" width="190" height="40" rx="10" fill="#e2e8f0"/><text x="530" y="143" text-anchor="middle" fill="#334155" font-weight="700">leaf: 0.0001</text>
<rect x="30" y="218" width="140" height="40" rx="10" fill="#e11d48"/><text x="100" y="243" text-anchor="middle" fill="#fff" font-weight="700">leaf: 0.41</text>
<rect x="210" y="218" width="140" height="40" rx="10" fill="#fef3c7" stroke="#d97706"/><text x="280" y="243" text-anchor="middle" fill="#78350f" font-weight="700">dest_cnt_1h > 3?</text>
<text x="230" y="92" fill="#64748b">yes</text><text x="470" y="92" fill="#64748b">no</text>
<text x="128" y="196" fill="#64748b">yes</text><text x="246" y="196" fill="#64748b">no</text>
<text x="560" y="250" text-anchor="middle" fill="#94a3b8">(not split further)</text>
</g>
</svg>
:::

How does training choose the questions? Greedily, one node at a time. For every feature and every possible cut point, it measures how much the split would **reduce the loss** (make the two halves "purer": one side mostly fraud, the other mostly not), and picks the best. Then it repeats inside each half, until a stopping rule (maximum depth, minimum examples per leaf) says stop.

Trees are wonderful: they handle any mix of features, need no scaling (a split on `amount > 180,000` works the same as on `log_amount > 12.1`), capture interactions ("TRANSFER *and* drains the account"), and are readable. Their weakness: a single deep tree **overfits** badly, memorising quirks, and a shallow one underfits. The fix is to use many trees.

## Two ways to combine trees

**Bagging (random forests).** Leo Breiman, 2001. Train hundreds of deep trees *independently*, each on a random sample of rows and a random subset of features, and average their votes. Each tree overfits differently; averaging cancels much of the noise. Robust and nearly impossible to break, but each tree learns the same things over and over.

**Boosting.** Train trees *one after another*, where each new tree focuses on **what the previous trees got wrong**. Jerome Friedman's **gradient boosting machine** (1999 to 2001) made this precise: each new tree is fitted to the **gradient** of the loss, which for squared error is simply the **residual**, the difference between the truth and the current prediction. The final model is the sum of all trees, each scaled down by a **learning rate**.

:::analogy A team of editors
Bagging is a hundred editors each reading the manuscript independently and voting on each sentence. Boosting is a relay: the first editor fixes the biggest problems, the second reads the result and fixes what remains, the third fixes what the second missed. Each editor is only allowed small changes (the learning rate), so no single one can wreck the text.
:::

Watch boosting fit a curve one tree at a time. Each round adds one small tree (here a single split, a "stump") fitted to the current residuals.

[[sim:boosting]]

For classification, boosting works in **log-odds** space: the trees' outputs are summed into a raw score, and the sigmoid function `1 / (1 + e^-raw)` turns it into a probability. The residuals become gradients of the log loss, `y - p`: positive for under-predicted frauds, negative for over-predicted legitimate payments.

## LightGBM: boosting, but fast

Gradient boosting was accurate but slow on big data: finding the best split means trying every value of every feature. **XGBoost** (Tianqi Chen, 2014) made it fast and won so many competitions it became a legend. **LightGBM** (Microsoft Research, Guolin Ke and colleagues, NeurIPS 2017) made it faster still, with four ideas:

1. **Histogram-based splits.** Before training, each feature's values are bucketed into at most 255 bins. Finding the best split means scanning 255 bin totals instead of a million sorted values. Huge speed-up, little accuracy loss.
2. **Leaf-wise growth.** Most libraries grow trees level by level. LightGBM always splits the single leaf with the biggest loss reduction, wherever it is. That reaches lower loss with fewer leaves, so trees are limited by `num_leaves` rather than depth. It can overfit on small data, which is why `min_child_samples` matters.
3. **GOSS (Gradient-based One-Side Sampling).** Rows with small gradients are already well predicted; keep all rows with large gradients and only a random sample of the rest.
4. **EFB (Exclusive Feature Bundling).** Features that are rarely non-zero at the same time are bundled into one, shrinking the width of sparse data.

LightGBM also supports **categorical features** natively: rather than one-hot encoding, it finds the best grouping of categories for a split ("TRANSFER or CASH_OUT" versus the rest), exactly what our `type_code` needs.

## Reading the training code

### The hyperparameters

```python file=src/fraud/training/train.py
PROFILES = {
    # Champion baseline.
    "baseline": dict(
        num_leaves=31,
        learning_rate=0.05,
        min_child_samples=100,
        feature_fraction=0.8,
        bagging_fraction=0.8,
        bagging_freq=1,
        lambda_l2=1.0,
    ),
    # Wider trees, stronger regularisation; used as the shadow challenger.
    "deep": dict(
        num_leaves=63,
        learning_rate=0.05,
        min_child_samples=50,
        feature_fraction=0.7,
        bagging_fraction=0.8,
        bagging_freq=1,
        lambda_l2=5.0,
    ),
}
```

| Parameter | Meaning | baseline → deep |
|---|---|---|
| `num_leaves` | maximum leaves per tree; the main capacity control for leaf-wise trees | 31 → 63, more complex trees |
| `learning_rate` | how much each tree's output is scaled; smaller needs more trees but generalises better | 0.05 both |
| `min_child_samples` | a leaf must hold at least this many training rows; prevents rules based on a handful of payments | 100 → 50 |
| `feature_fraction` | each tree sees a random 80% (70%) of features; decorrelates trees, like a random forest | 0.8 → 0.7 |
| `bagging_fraction`, `bagging_freq` | each tree trains on a random 80% of rows, re-sampled every 1 iteration | same |
| `lambda_l2` | L2 regularisation: penalises large leaf values, shrinking extreme scores | 1.0 → 5.0 |

`dict(num_leaves=31, ...)` builds a dictionary with keyword syntax, a tidy alternative to `{"num_leaves": 31, ...}` when keys are valid Python names.

### Assembling the parameters

```python file=src/fraud/training/train.py
params = dict(
    objective="binary",
    metric="average_precision",
    verbosity=-1,
    seed=seed,
    **PROFILES[profile],
)
```

`**PROFILES[profile]` **unpacks** the chosen profile's dictionary into keyword arguments, so `params` gets the shared settings plus the profile's. `objective="binary"` means log loss on 0/1 labels; `metric="average_precision"` is what early stopping watches (PR-AUC, Chapter 13); `verbosity=-1` silences logs; `seed` makes runs repeatable.

### Datasets and training

```python file=src/fraud/training/train.py
dtrain = lgb.Dataset(X[tr], y[tr], feature_name=FEATURE_NAMES, categorical_feature=["type_code"])
dval = lgb.Dataset(X[va], y[va], reference=dtrain)
booster = lgb.train(
    params,
    dtrain,
    num_boost_round=num_rounds,
    valid_sets=[dval],
    callbacks=[lgb.early_stopping(100, verbose=False), lgb.log_evaluation(0)],
)
```

- `lgb.Dataset` wraps the data and builds the histograms. `feature_name` stores the 21 names inside the model, which is what lets the serving code check them later. `categorical_feature=["type_code"]` turns on native categorical splits.
- `reference=dtrain` makes the validation set reuse the training set's bin boundaries; otherwise the same value could fall in different bins.
- `num_boost_round=600` is the maximum number of trees.
- **Callbacks** are functions LightGBM calls after each round. `early_stopping(100)` stops if the validation metric has not improved for 100 rounds; `log_evaluation(0)` turns off per-round printing.
- The result is a `Booster`: the trained ensemble. `booster.best_iteration` records the best round.

### Predicting and saving

```python file=src/fraud/training/train.py
p_val = np.asarray(booster.predict(X[va], num_iteration=booster.best_iteration))
```

`predict` returns probabilities (because the objective is binary), using only the trees up to the best iteration. The model is saved as a plain text file listing every tree's splits and leaf values:

```python file=src/fraud/training/train.py
booster.save_model(out / f"{args.profile}.txt", num_iteration=booster.best_iteration)
```

`out / "baseline.txt"` uses `pathlib`'s `/` operator to join paths, cleaner and more portable than string concatenation.

### Feature importance

```python file=src/fraud/training/train.py
importance = dict(zip(FEATURE_NAMES, booster.feature_importance("gain").round(2).tolist(), strict=True))
```

`feature_importance("gain")` returns, for each feature, the total loss reduction from all splits on it. High gain means the model relies on it. It is logged to MLflow as `feature_importance.json`. Expect `drains_account`, `type_code`, `amount_to_avg_24h` and the `dest_*` counts near the top.

### Serving: one row, one thread

```python file=src/fraud/serving/models.py
def predict(self, x: np.ndarray) -> float:
    return float(self.booster.predict(x, num_threads=1)[0])
```

At serving time we predict one row at a time. LightGBM would normally spread work over all cores, but starting threads for a single row costs more than the prediction itself (tens of microseconds), and two uvicorn workers would fight over cores. `num_threads=1` keeps inference fast and predictable. `[0]` takes the single prediction out of the returned array and `float(...)` converts NumPy's `float64` to a plain Python float for JSON.

## Try it on the platform

:::try Look inside the model
1. In MLflow ([localhost:5000](http://localhost:5000)), open the latest run and click **Artifacts → feature_importance.json**. Which three features matter most? Do they match the fraud story?
2. Download the model: under **Artifacts → model** you will find the LightGBM model file. Open it in a text editor and search for `Tree=0`: you are reading the first tree's splits and leaf values.
3. Train both profiles locally and compare: `python -m fraud.training.train --rows 300000 --profile baseline --no-mlflow` and the same with `--profile deep`. Compare `best_iteration`, `pr_auc` and `precision_at_recall` in the printed JSON.
4. Experiment: copy the `baseline` profile to a new one called `tiny` with `num_leaves=4` and train it. How much does PR-AUC drop?
:::

## Summary

- Tabular data favours tree ensembles: no scaling, natural interactions, strong accuracy.
- A tree greedily picks the split that most reduces loss; single trees overfit.
- Bagging averages independent deep trees; boosting adds small trees sequentially, each fitting the current residuals (gradients), scaled by a learning rate.
- LightGBM speeds boosting up with histograms, leaf-wise growth, GOSS and EFB, and handles categorical features natively.
- `PROFILES` sets capacity (`num_leaves`), regularisation (`min_child_samples`, `lambda_l2`) and randomness (`feature_fraction`, `bagging_*`); early stopping picks the number of trees.
- Serving predicts one row with one thread for low, stable latency.

## Watch

[[video:_L39rN6gz7Y|Decision and Classification Trees, Clearly Explained|StatQuest with Josh Starmer|English|18 min]]
[[video:J4Wdy0Wc_xQ|Random Forests Part 1: Building, Using and Evaluating|StatQuest with Josh Starmer|English|10 min]]
[[video:3CC4N4z3GJc|Gradient Boost Part 1 (of 4): Regression Main Ideas|StatQuest with Josh Starmer|English|16 min]]

:::watch Going further
StatQuest's Gradient Boost series continues with parts on classification (part 3 is the one that matches our model), and the same channel has a series on XGBoost whose ideas carry over to LightGBM. The LightGBM paper, "LightGBM: A Highly Efficient Gradient Boosting Decision Tree" (NeurIPS 2017), is short and readable after this chapter.
:::

## Certification

[[cert:Databricks Certified Machine Learning Associate|Databricks|https://www.databricks.com/learn/certification/machine-learning-associate|Covers tree-based models, hyperparameter tuning and evaluation in a production setting.]]

## Exercises

:::exercise Bagging or boosting?
For each statement, say whether it describes bagging, boosting, or both: (a) trees are trained independently and can be built in parallel; (b) each tree corrects the previous ones; (c) uses random subsets of rows; (d) a learning rate scales each tree's contribution.
???
(a) Bagging. (b) Boosting. (c) Both: random forests sample rows, and LightGBM's `bagging_fraction` does too. (d) Boosting.
:::

:::exercise Residuals by hand
Three payments have true labels 1, 0, 0. The current model predicts 0.3, 0.2, 0.05. Using the log-loss gradient `y - p`, what will the next tree try to predict for each?
???
1 - 0.3 = 0.7; 0 - 0.2 = -0.2; 0 - 0.05 = -0.05. The next tree pushes the first payment's score up strongly, the second down a bit, the third barely at all.
:::

:::exercise Read the parameters
Which two parameter changes from `baseline` to `deep` increase model capacity, and which two reduce overfitting risk?
???
More capacity: `num_leaves` 31 → 63 and `min_child_samples` 100 → 50 (smaller leaves allowed). Less overfitting: `lambda_l2` 1.0 → 5.0 (stronger regularisation) and `feature_fraction` 0.8 → 0.7 (more randomness between trees).
:::

:::exercise Learning rate trade-off
If you changed `learning_rate` from 0.05 to 0.5, what would you expect for `best_iteration` and for test PR-AUC?
???
`best_iteration` would fall sharply (maybe ten times fewer trees), since each tree makes bigger steps. Test PR-AUC would usually be somewhat lower: big steps overshoot and overfit faster. Small learning rates with more trees generalise better, at the cost of training time.
:::

:::exercise Why num_threads=1?
The API's p95 latency is 48 ms at 500 events per second. A colleague suggests removing `num_threads=1` "to use all cores". What is likely to happen?
???
Latency would probably get worse and less predictable. Each single-row prediction would start or coordinate several threads, which costs more than the tiny prediction itself, and the two uvicorn workers (plus other containers) would compete for the same cores. Multi-threading helps for large batch predictions, not for one row at a time.
:::
