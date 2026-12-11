---
title: Machine Learning Foundations
part: 3
subtitle: Learning from examples, measuring honestly, and why accuracy lies when fraud is rare
minutes: 60
learn: explain supervised classification in plain words; split data correctly, and know why our split is by time; recognise overfitting and how validation sets catch it; read a confusion matrix and compute precision and recall by hand; choose a decision threshold; understand ROC-AUC, PR-AUC and precision at 80% recall, the metric this project reports
---

## What "learning" means

Imagine you join a bank's fraud team. On your first day, a senior investigator hands you a stack of a thousand old payments, each stamped FRAUD or OK, and says: "Study these. Tomorrow you'll judge new ones." By evening you have noticed patterns: fraud is usually a TRANSFER followed by a CASH_OUT; it often empties the account completely; the receiving account suddenly gets many transfers from strangers. You have **learned from labelled examples**.

That is **supervised learning**. A machine learning model is given many examples of inputs (**features**: the 21 numbers describing a payment) paired with the right answer (the **label**: `is_fraud`, 0 or 1), and it adjusts itself to map inputs to answers. Then it is used on new inputs whose answer nobody knows yet. When the answer is a category, it is called **classification**; with two categories, **binary classification**. When the answer is a number (a house price), it is **regression**.

| Term | In our project |
|---|---|
| Example, row, sample | one payment |
| Features, X | the 21 numbers from `features.py` |
| Label, target, y | `is_fraud` |
| Model | a LightGBM booster (Chapter 15) |
| Training | `lgb.train(...)` in `train.py` |
| Prediction, score | a probability between 0 and 1 from `booster.predict` |
| Inference, serving | the FastAPI service computing scores live |

Our model does not output "fraud" or "OK" directly. It outputs a **score**, which we can read as the probability that the payment is fraud. A separate **decision threshold** turns scores into decisions: block if the score is at least 0.62, for example. Keeping the score and the decision separate is powerful, as you will see.

## How a model learns, in one paragraph

Every model has adjustable internal numbers called **parameters** (for trees: where to split and what to predict in each leaf). Training defines a **loss function** that measures how wrong the predictions are on the training examples, and then searches for parameters that make the loss small. For binary classification the standard loss is **log loss** (also called binary cross-entropy): for each example, `-log(p)` if it is fraud and `-log(1 - p)` if it is not. Predict 0.99 for a real fraud and you pay almost nothing (0.01); predict 0.01 for a real fraud and you pay a lot (4.6). It rewards confident correct answers and punishes confident wrong ones severely. `objective="binary"` in `train.py` tells LightGBM to minimise exactly this.

The other settings you choose *before* training (how deep the trees are, how fast to learn) are **hyperparameters**. `PROFILES` in `train.py` holds two sets of them.

## Splitting data: the exam must be unseen

If you studied a thousand examples and were then tested on the same thousand, you could score perfectly by memorising them, without learning anything general. Models are the same. So we split the labelled data:

- **Training set**: the model learns from it.
- **Validation set**: used during development to tune choices (when to stop training, which threshold to use) and compare models.
- **Test set**: touched once at the very end to report an honest score.

Most tutorials split randomly. **For fraud, random splits are wrong.** Fraud patterns and customer behaviour change over time, and in production the model always predicts the *future* from the *past*. A random split lets the model train on Tuesday's payments and be tested on Monday's, quietly peeking at the future. Worse, rolling features computed over time leak information between neighbouring rows. So `train.py` splits by time:

```python file=src/fraud/training/train.py
def time_split(df: pd.DataFrame, val_frac: float, test_frac: float) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    t = df["ts"].to_numpy()
    t_val, t_test = np.quantile(t, [1 - val_frac - test_frac, 1 - test_frac])
    return t < t_val, (t >= t_val) & (t < t_test), t >= t_test
```

`np.quantile(t, [0.7, 0.8])` returns the timestamps below which 70% and 80% of payments fall. The function returns three **boolean masks** (arrays of True/False, one per row): the oldest 70% for training, the next 10% for validation, the newest 20% for testing. `X[tr]` then selects the training rows (boolean indexing, Chapter 8). The `&` combines two masks element by element.

:::figure A time-based split: the model is always evaluated on payments that happen after everything it learned from
<svg viewBox="0 0 720 120" width="720">
<g font-family="Inter, sans-serif">
<rect x="20" y="30" width="476" height="44" rx="10" fill="#d97706"/>
<rect x="500" y="30" width="66" height="44" rx="10" fill="#0284c7"/>
<rect x="570" y="30" width="130" height="44" rx="10" fill="#e11d48"/>
<text x="258" y="57" text-anchor="middle" fill="#fff" font-weight="700" font-size="14">train: oldest 70%</text>
<text x="533" y="57" text-anchor="middle" fill="#fff" font-weight="700" font-size="13">val 10%</text>
<text x="635" y="57" text-anchor="middle" fill="#fff" font-weight="700" font-size="14">test: newest 20%</text>
<line x1="20" y1="92" x2="700" y2="92" stroke="#94a3b8" stroke-width="2"/>
<polygon points="700,92 690,87 690,97" fill="#94a3b8"/>
<text x="360" y="112" text-anchor="middle" font-size="12" fill="#475569">time (payment timestamp)</text>
</g>
</svg>
:::

## Overfitting and underfitting

A model **overfits** when it learns the training data too well, including its noise and coincidences, and does worse on new data. It **underfits** when it is too simple to capture the real patterns. You detect overfitting by watching the validation score: as training continues, training loss keeps falling, but validation loss eventually stops improving and starts rising. The best model is at the turning point.

LightGBM builds its model in rounds (Chapter 15), so `train.py` uses **early stopping**: evaluate on the validation set after each round, and stop when the score has not improved for 100 rounds, keeping the best round (`booster.best_iteration`). Regularisation hyperparameters like `min_child_samples` and `lambda_l2` also fight overfitting by preventing the model from making decisions based on very few examples.

## The imbalance problem: why accuracy lies

In our synthetic data, about **one payment in 669 is fraud** (the README reports an imbalance ratio of 1:668). Now consider a "model" that always says OK. Its **accuracy** (fraction correct) is 668 / 669 = **99.85%**. It catches zero fraud. Accuracy is useless here.

We need metrics that focus on the rare class. They all come from the **confusion matrix**, which counts the four possible outcomes at a given threshold:

| | Actually fraud | Actually legitimate |
|---|---|---|
| **Flagged** | True positive (TP): fraud caught | False positive (FP): a customer annoyed |
| **Not flagged** | False negative (FN): fraud missed, money lost | True negative (TN): all fine |

From it:

- **Recall** = TP / (TP + FN): of all the fraud, what fraction did we catch? Also called sensitivity or true positive rate.
- **Precision** = TP / (TP + FP): of everything we flagged, what fraction was really fraud?
- **False positive rate** = FP / (FP + TN): of all legitimate payments, what fraction did we wrongly flag?

:::analogy A fishing net
Recall is how much of the fish in the lake ended up in your net. Precision is how much of what is in your net is actually fish, rather than boots and weeds. A huge net catches all the fish (high recall) and a lot of boots (low precision). A tiny net catches mostly fish (high precision) but misses most of them (low recall).
:::

## The threshold is a business decision

Lower the threshold and you flag more payments: recall goes up, precision goes down. Raise it and the opposite happens. There is no free lunch; the model's quality decides how good the trade-off *can* be, and the business decides *where* on the trade-off to sit, depending on the cost of a missed fraud versus the cost of an annoyed customer.

Explore it. Each dot below is a payment, placed by the score a model gave it; red ones are real fraud. Drag the threshold.

[[sim:threshold]]

## Curves and the numbers this project reports

Sweep the threshold from 1 down to 0 and record the result at each point, and you get a curve:

- The **ROC curve** plots recall (true positive rate) against false positive rate. Its area, **ROC-AUC**, is the probability that a random fraud gets a higher score than a random legitimate payment. 0.5 is coin-flipping, 1.0 is perfect.
- The **precision-recall (PR) curve** plots precision against recall. Its area, **PR-AUC** (computed as *average precision*), summarises how well the model keeps precision high as recall increases.

With heavy imbalance, ROC-AUC flatters: the false positive rate divides by the huge number of legitimate payments, so even thousands of false alarms look like a tiny rate. A model can have ROC-AUC 0.98 and still flag nine innocent customers for every fraud. **PR-AUC** is the honest summary for rare events, which is why `train.py` sets `metric="average_precision"` for early stopping.

Finally, the headline metric. A fraud team typically says: "we must catch at least 80% of fraud; at that level, how precise can you be?" That is **precision at 80% recall**:

```python file=src/fraud/training/train.py
def precision_at_recall(y: np.ndarray, p: np.ndarray, target: float) -> tuple[float, float]:
    """Highest precision achievable with recall >= target, and the threshold that gives it."""
    precision, recall, thresholds = precision_recall_curve(y, p)
    ok = recall[:-1] >= target
    if not ok.any():
        return 0.0, 1.0
    idx = np.argmax(np.where(ok, precision[:-1], -1))
    return float(precision[idx]), float(thresholds[idx])
```

- scikit-learn's `precision_recall_curve` returns arrays of precision and recall for every possible threshold, plus the thresholds themselves. The precision and recall arrays have one extra final element (recall 0, precision 1) with no threshold, which is why the code slices `[:-1]`.
- `ok` is a boolean mask: which thresholds achieve at least the target recall?
- `np.where(ok, precision[:-1], -1)` keeps the precision where `ok` is True and puts -1 elsewhere, so `np.argmax` finds the position of the best precision among acceptable thresholds.
- The function returns both the precision and the threshold that achieves it.

Crucially, `train()` picks the threshold on the **validation** set and then *measures* it on the **test** set, so the reported numbers reflect what would happen in production with a threshold chosen in advance. Our README reports **precision 0.77 at 80% recall** and **PR-AUC 0.87**: catch four out of five frauds, and roughly three of every four alerts are real fraud. For comparison, a random model's PR-AUC would be about 0.0015, the fraud rate.

:::deep Calibration
A model is **calibrated** if, among payments scored 0.3, about 30% are really fraud. Tree ensembles trained with log loss are usually reasonably calibrated, but not perfectly, and techniques such as Platt scaling or isotonic regression fix that. Calibration matters when you use the score as a probability (for expected-loss calculations); it does not matter for ranking metrics like PR-AUC or for a fixed threshold.
:::

## Try it on the platform

:::try Read the model's report card
1. Open MLflow at [localhost:5000](http://localhost:5000), click the experiment **fraud-detection**, and open the most recent run.
2. In **Metrics**, find `test_precision_at_recall`, `test_pr_auc`, `test_roc_auc`, `test_precision_at_val_threshold`, `test_recall_at_val_threshold` and `imbalance_ratio`. Notice ROC-AUC is much closer to 1 than PR-AUC: the flattery effect.
3. Note `decision_threshold`. Now score a payment from Chapter 1's `curl` example and compare the returned `score` with that threshold to see why it was or was not flagged.
4. On your own machine, train a tiny model without MLflow and read the printed JSON: `python -m fraud.training.train --rows 200000 --no-mlflow`. Compare `precision_at_val_threshold` with `precision_at_recall`. They differ because one threshold was chosen on validation data and the other is the best possible on test data.
:::

## Summary

- Supervised classification learns a mapping from features to labels from labelled examples; our model outputs a fraud score, and a threshold turns it into a decision.
- Training minimises a loss (log loss for us) over parameters; hyperparameters are chosen beforehand.
- Train, validation and test sets must be separate; for fraud, split by time so the model never sees the future.
- Overfitting shows up as validation scores getting worse while training scores improve; early stopping and regularisation fight it.
- With 1:668 imbalance, accuracy is meaningless. Use precision, recall, the PR curve and PR-AUC. ROC-AUC flatters.
- The project reports precision at 80% recall with a threshold chosen on validation: 0.77, with PR-AUC 0.87.

## Watch

[[video:Gv9_4yMHFhI|A Gentle Introduction to Machine Learning|StatQuest with Josh Starmer|English|13 min]]
[[video:Kdsp6soqA7o|The Confusion Matrix|StatQuest with Josh Starmer|English|7 min]]
[[video:vP06aMoz4v8|Sensitivity and Specificity|StatQuest with Josh Starmer|English|12 min]]
[[video:4jRBRDbJemM|ROC and AUC, Clearly Explained|StatQuest with Josh Starmer|English|16 min]]

## Certification

[[cert:Databricks Certified Machine Learning Associate|Databricks|https://www.databricks.com/learn/certification/machine-learning-associate|Covers the ML workflow end to end: data splits, evaluation metrics, model tracking with MLflow. A natural first ML certificate after this part of the book.]]
[[cert:AWS Certified Machine Learning Engineer, Associate|Amazon Web Services|https://aws.amazon.com/certification/certified-machine-learning-engineer-associate/|For engineers who build and operate ML systems on AWS; strong overlap with Chapters 13 to 18.]]

## Exercises

:::exercise Compute by hand
At some threshold, a model flags 50 payments, of which 40 are fraud. There were 60 frauds in total among 30,000 payments. Compute precision, recall, false positive rate and accuracy.
???
TP = 40, FP = 10, FN = 20, TN = 30,000 - 40 - 10 - 20 = 29,930. Precision = 40/50 = 0.80. Recall = 40/60 = 0.667. FPR = 10/(10 + 29,930) = 0.00033. Accuracy = (40 + 29,930)/30,000 = 0.999. Accuracy looks superb even though a third of the fraud was missed.
:::

:::exercise Log loss intuition
For a real fraud (label 1), compute the log loss when the model predicts 0.9, 0.5 and 0.1. Use natural logarithms.
???
-ln(0.9) = 0.105; -ln(0.5) = 0.693; -ln(0.1) = 2.303. Being confidently wrong costs over 20 times more than being confidently right.
:::

:::exercise Spot the leak
A colleague splits the data randomly and gets PR-AUC 0.97 instead of 0.87. Give two reasons the random split's score is too optimistic.
???
(1) The model trains on payments from the future relative to some test payments, so it can learn patterns (for example, a specific mule account being used) that it could not have known at prediction time. (2) Neighbouring payments from the same fraud burst end up in both training and test sets; the model effectively recognises the same event twice. A time split reflects how the model is actually used.
:::

:::exercise Choosing the threshold
Each missed fraud costs on average ₹40,000. Each false alarm costs ₹200 in customer support and goodwill. Threshold A gives 85% recall with 1,000 false alarms per day; threshold B gives 80% recall with 300 false alarms per day. There are 100 frauds per day. Which is cheaper?
???
A: missed 15 frauds × 40,000 = 600,000; false alarms 1,000 × 200 = 200,000; total 800,000. B: missed 20 × 40,000 = 800,000; 300 × 200 = 60,000; total 860,000. Threshold A is cheaper per day, despite more false alarms. The right threshold depends on the costs, which is why it is a business decision.
:::

:::exercise Read the code
In `precision_at_recall`, what is returned if no threshold reaches the target recall, and why is that a sensible default?
???
It returns precision 0.0 and threshold 1.0. A precision of zero makes the model fail any `--min-precision` gate in CI, and a threshold of 1.0 flags nothing, a conservative default that will not block customers based on a model that cannot meet the requirement.
:::
