---
title: Shadow Deployment and Safe Model Releases
part: 4
subtitle: Testing a new model on real traffic without letting it make a single real decision
minutes: 40
learn: compare release strategies (big bang, blue-green, canary, A/B, shadow); explain why ML models need special care when released; read the champion/challenger shadow code; interpret disagreement rate, score delta and fraud-rate-by-model metrics; decide when a challenger is ready to promote
---

## Why releasing a model is scary

A new model can pass every offline test and still misbehave in production. The live data may have drifted since the training snapshot. A feature might be computed slightly differently online (Chapter 14). The new model might be slower. Or it might simply flag twice as many customers as the old one, which the fraud operations team will discover on Monday morning when their queue has doubled.

Software engineers have developed several **release strategies** to limit the damage of a bad release. Each fits different risks.

| Strategy | How it works | Risk to users | What you learn |
|---|---|---|---|
| **Big bang** | replace the old version with the new one for everyone | full | everything, the hard way |
| **Blue-green** | run old (blue) and new (green) side by side; switch all traffic at once; switch back if needed | full, but fast rollback | whether it works under real traffic |
| **Canary** | send a small share (1%, then 5%, 25%...) of traffic to the new version; widen if healthy | limited to the canary share | real behaviour on a sample |
| **A/B test** | split users randomly between versions for a long period and compare business outcomes statistically | the B group | which version is better for the business |
| **Shadow** | the new version receives a copy of all traffic, but its answers are only recorded, never used | **none** | how it would have behaved on everything |

The name "canary" comes from coal miners who carried canaries underground: the bird would show signs of toxic gas before the miners did.

For a fraud model, **shadow deployment** is especially attractive: every decision blocks or allows real money, so even a 1% canary means real customers affected by an unproven model. In shadow mode the challenger sees every payment, scores it, and we compare, with zero customer impact.

:::figure Shadow deployment: both models score every payment; only the champion's decision is returned
<svg viewBox="0 0 720 220" width="720">
<g font-family="Inter, sans-serif" font-size="12">
<rect x="20" y="86" width="110" height="48" rx="12" fill="#4f46e5"/><text x="75" y="115" text-anchor="middle" fill="#fff" font-weight="700">payment</text>
<rect x="190" y="86" width="120" height="48" rx="12" fill="#dc2626"/><text x="250" y="108" text-anchor="middle" fill="#fff" font-weight="700">features</text><text x="250" y="124" text-anchor="middle" fill="#fee2e2">(Redis)</text>
<rect x="380" y="30" width="150" height="48" rx="12" fill="#0d9488"/><text x="455" y="52" text-anchor="middle" fill="#fff" font-weight="700">champion</text><text x="455" y="68" text-anchor="middle" fill="#ccfbf1">decides</text>
<rect x="380" y="142" width="150" height="48" rx="12" fill="#fef3c7" stroke="#d97706" stroke-dasharray="5 4"/><text x="455" y="164" text-anchor="middle" fill="#92400e" font-weight="700">challenger</text><text x="455" y="180" text-anchor="middle" fill="#92400e">scores in shadow</text>
<rect x="590" y="30" width="110" height="48" rx="12" fill="#0f172a"/><text x="645" y="58" text-anchor="middle" fill="#fff" font-weight="700">response</text>
<rect x="590" y="142" width="110" height="48" rx="12" fill="#0284c7"/><text x="645" y="164" text-anchor="middle" fill="#fff" font-weight="700">metrics</text><text x="645" y="180" text-anchor="middle" fill="#e0f2fe">only</text>
<g stroke="#94a3b8" stroke-width="2" fill="none"><path d="M130 110 L190 110"/><path d="M310 110 L380 54"/><path d="M310 110 L380 166"/><path d="M530 54 L590 54"/><path d="M530 166 L590 166"/><path d="M455 78 L455 142" stroke-dasharray="4 4"/></g>
<text x="462" y="114" fill="#64748b">compare</text>
</g>
</svg>
:::

## How this platform does it

Both models live in the same process, loaded by `ModelStore` under the aliases `champion` and `challenger` (Chapter 16). The `/score` handler predicts with the champion, decides, and then schedules the shadow comparison as a background task (Chapter 17):

```python file=src/fraud/serving/app.py
async def shadow_score(
    store: ModelStore, x: np.ndarray, champion_scores: np.ndarray, champion_decisions: np.ndarray
) -> None:
    challenger = store.get("challenger")
    if challenger is None or challenger.version == store_version(store, "champion"):
        return
    t0 = time.perf_counter()
    scores = challenger.predict_many(x)
    m.INFERENCE_LATENCY.labels(role="challenger").observe(time.perf_counter() - t0)
    for score, champion_score, champion_decision in zip(scores, champion_scores, champion_decisions, strict=True):
        decision = _record("challenger", float(score), challenger.threshold)
        m.SHADOW_COMPARISONS.inc()
        m.SHADOW_SCORE_DELTA.observe(abs(float(score) - float(champion_score)))
        if decision != bool(champion_decision):
            m.SHADOW_DISAGREEMENTS.labels(champion_decision="fraud" if champion_decision else "legit").inc()
```

Notice the design choices:

- The challenger receives **the exact same feature vector** `x` the champion used. Any difference in decisions is due to the models, not to a second Redis read seeing newer data.
- Each model uses **its own threshold**, read from its own version tag. Comparing raw scores alone would mislead, since the two models' scores are on different scales.
- It records four things: the challenger's own inference latency, its decision counts (through `_record`, labelled `role="challenger"`), the absolute score difference, and disagreements, split by what the champion decided.
- If no challenger is loaded, it returns immediately: shadow mode is optional. It also returns when the challenger *is* the champion, right after a promotion, because a model compared with itself always agrees.
- It works on a matrix of rows, so one call shadows a single request or a whole `/score/batch` call, with one vectorised `predict_many`.

An alternative architecture duplicates traffic at the network level: a service mesh or proxy (Istio, Envoy) mirrors each request to a separate challenger service. That isolates the challenger's CPU and crashes from the champion, at the cost of more infrastructure and of the challenger reading features separately. The in-process approach is simpler and makes comparisons exact.

## Reading the shadow metrics

The Grafana dashboard (Chapter 22) has four panels for shadow mode. What do they tell you?

**Disagreement rate** = disagreements / comparisons. Suppose it is 0.4%. With 500 payments per second, that is two disagreements per second. Most are near the threshold, where small score differences flip decisions.

**Disagreement by champion decision** splits that rate. "Champion said fraud, challenger said legit" are cases the challenger would *release*; "champion said legit, challenger said fraud" are cases it would *newly block*. Which side dominates tells you whether the challenger is more or less aggressive.

**Fraud rate by model** compares the share of payments each model flags. If the champion flags 0.2% and the challenger 0.5%, promoting it would more than double the review queue. That is an operational question, not just a modelling one.

**Score delta (p50, p95)** shows how far apart the scores are. A tiny median with a long tail means the models agree on most payments but diverge sharply on some; those are the payments to investigate.

**Inference latency by role** checks that the challenger is not slower, since after promotion it would be on the critical path.

:::warn What shadow mode cannot tell you
Shadow mode shows how the challenger **behaves**, not whether it is **right**. Fraud labels arrive days or weeks later (chargebacks, customer complaints). To measure accuracy, store both models' scores with the transaction ID (the bridge publishes results to the `scores` topic, including the synthetic label, precisely so that this can be analysed later) and evaluate once labels are known. In our synthetic world the label is known immediately; in a real bank, it is not.

Because the replayed stream carries its label, the bridge also counts each champion decision against it, by model version: `bridge_outcomes_total{decision, label, model_version}`, the four cells of a confusion matrix (Chapter 13). Grafana divides them into live precision (`TP / (TP + FP)`) and recall (`TP / (TP + FN)`) over the last hour, one line per model version, so a promotion shows up as a new line. Treat it as a replay-only luxury: with real traffic the label is missing at scoring time, the counters stay empty, and the same calculation has to wait for chargebacks.
:::

Play with a champion and a challenger below. Change how different the challenger is and where its threshold sits, and watch the shadow metrics react.

[[sim:shadow]]

## When to promote

A reasonable checklist before running `promote.py`:

1. **Offline**: the challenger's test precision at 80% recall is at least as good as the champion's (it is tagged on the version), and it passed the CI gate.
2. **Behaviour**: shadow fraud rate is within a range operations can handle; disagreement rate has been stable for at least a few days, covering weekdays and weekends.
3. **Latency**: challenger inference p95 is no worse than the champion's.
4. **Accuracy on matured labels**: where labels have arrived, the challenger catches more fraud for the same alert volume.
5. **Reversibility**: `previous-champion` exists, and someone is watching the dashboard after the alias moves.

## Try it on the platform

:::try Watch the shadow in Grafana
1. Open Grafana at [localhost:3000](http://localhost:3000) (the fraud dashboard is the home page).
2. Find **Champion / challenger disagreement**, **Fraud rate by model**, **Score delta** and **Inference latency p95: champion vs challenger**. With the default `baseline` champion and `deep` challenger you should see a small, non-zero disagreement.
3. Query Prometheus directly at [localhost:9090](http://localhost:9090) with `sum(rate(fraud_shadow_disagreements_total[5m])) by (champion_decision)`.
4. Promote (Chapter 16). Within seconds both aliases point at the same version. The service then pauses the shadow comparison, because a model compared with itself would always agree: the comparison counters stop increasing and the disagreement panel goes blank until a new challenger is registered.
5. Train a new challenger to restart the experiment: `docker compose run --rm trainer python -m fraud.training.train --rows 300000 --profile baseline --register --alias challenger --out /tmp/artifacts`.
:::

## Summary

- Release strategies trade risk against learning: big bang, blue-green, canary, A/B, shadow.
- Shadow deployment runs the new model on all real traffic with zero impact on decisions, ideal for high-stakes models.
- Here, the challenger scores the same feature vector in a background task, with its own threshold, and Prometheus records decisions, disagreements, score deltas and latency.
- Shadow metrics show behaviour, not correctness; correctness needs labels, which in real fraud arrive late.
- Promote when offline quality, shadow behaviour, latency and (eventually) matured labels all agree, and keep rollback ready.

## Watch

[[video:iY55ihGcsOM|What Is MLOps?|MATLAB|English|short]]

:::watch Going further
Search YouTube for "shadow deployment machine learning" and "canary deployment Kubernetes". Talks from companies such as Uber, Stripe and PayPal on their ML platforms describe this exact champion/challenger pattern at scale.
:::

## Certification

[[cert:AWS Certified Machine Learning Engineer, Associate|Amazon Web Services|https://aws.amazon.com/certification/certified-machine-learning-engineer-associate/|Deployment strategies (shadow variants, blue-green, canary) for ML endpoints are explicit exam topics.]]

## Exercises

:::exercise Pick a strategy
Choose a release strategy for each and say why: (a) a new homepage design; (b) a new fraud model; (c) a database driver upgrade in the scoring API; (d) a recommendation model whose goal is more purchases.
???
(a) A/B test: you want to measure a business outcome (clicks, sign-ups) statistically. (b) Shadow first, possibly followed by a small canary: decisions affect real money. (c) Canary or blue-green: it is a technical change; watch error rates and latency on a small share, roll back fast. (d) A/B test: shadow mode cannot measure purchases, because the recommendations are never shown to users.
:::

:::exercise Compute the rates
In five minutes, 150,000 payments were compared. The champion flagged 300; the challenger flagged 420. There were 180 disagreements: 30 where the champion said fraud and the challenger legit. What is the disagreement rate, and how many payments would the challenger newly block?
???
Disagreement rate = 180 / 150,000 = 0.12%. Newly blocked = 180 - 30 = 150 (champion legit, challenger fraud). Check: 300 - 30 + 150 = 420, the challenger's total. The challenger is more aggressive: 40% more alerts.
:::

:::exercise Same features, on purpose
Why does `shadow_score` receive `x` from the request instead of fetching features from Redis again?
???
A second fetch could see different data (a Spark micro-batch may have written in between), making differences partly due to features rather than models. It would also add a Redis round trip per request. Reusing `x` makes the comparison exact and cheap.
:::

:::exercise Design a better comparison
Labels arrive 30 days later in a table `chargebacks(tx_id, fraud_confirmed)`. Describe how you would measure which model is more accurate, using data the platform already produces.
???
The bridge publishes each scoring result to the Kafka topic `scores`. Extend the result to include the challenger's score (or log shadow scores to the same topic), store the topic in a table (for example with a Spark job writing to Parquet or Delta), and after 30 days join it with `chargebacks` on `tx_id`. Then compute precision and recall at each model's threshold, and PR-AUC for each model's scores, on the same set of transactions.
:::
