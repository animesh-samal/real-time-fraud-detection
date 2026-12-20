---
title: Where to Go Next
part: 6
subtitle: Databricks, the wider data and ML ecosystem, projects to build, and a certification path
minutes: 40
learn: understand the Databricks platform (lakehouse, Delta Lake, Unity Catalog, Workflows, MLflow) and get started on its Free Edition; know the main tools that extend each part of this platform; pick an extension project; plan a learning and certification path for your target role
---

## You have read a whole platform

Look back at what you can now explain: how a payment becomes a Kafka event, how Spark folds events into per-minute buckets, how Redis serves them in a millisecond, how a gradient-boosted model was trained without peeking at the future, how FastAPI wraps it, how a challenger is tested in shadow, how Docker, Kubernetes, Prometheus and GitHub Actions run and watch the whole thing. Most engineers learn these one by one over years, in disconnected tutorials. You have seen how they fit together in one working system, which is the rarer and more valuable understanding.

This last chapter is a map of the territory beyond the book.

## Databricks, properly

You met Databricks briefly in Chapter 11. It deserves a longer look, because it is where a great deal of the industry's data engineering and ML work actually happens, and many job descriptions ask for it by name.

### What it is

**Databricks** is a managed data and AI platform, built by the creators of Apache Spark, running on AWS, Azure and Google Cloud. You log into a web workspace; behind it, Databricks starts and manages compute in your cloud account (or, increasingly, in its own **serverless** compute). Its central idea is the **lakehouse**: keep all data as open files (Parquet) in cheap cloud object storage like a *data lake*, but add the reliability, performance and governance of a *data warehouse* on top.

| Building block | What it does | Where you met the idea |
|---|---|---|
| **Apache Spark** | the distributed engine underneath | Chapter 11 |
| **Delta Lake** | a table format on Parquet files with ACID transactions, schema enforcement, time travel (query old versions), and streaming reads and writes | checkpoints, idempotent writes |
| **Unity Catalog** | one place to define who can read which catalog, schema, table, model or file, with lineage and auditing | ConfigMaps and RBAC, at data scale |
| **Notebooks** | collaborative Python, SQL and Scala notebooks attached to compute | Jupyter-like |
| **Lakeflow Jobs (Workflows)** | schedule and orchestrate notebooks, scripts and pipelines | CronJobs, CI |
| **Lakeflow Spark Declarative Pipelines** | declare streaming and batch tables; Databricks manages the execution, retries and data quality checks (formerly Delta Live Tables, DLT) | our Spark job, declaratively |
| **MLflow (managed)** | experiments, the model registry (in Unity Catalog) and model serving endpoints | Chapter 16 |
| **Databricks SQL** | a SQL warehouse and dashboards for analysts | Grafana, for business data |

### How this platform would look on Databricks

- The producer still writes to Kafka (or Confluent Cloud, or Amazon MSK).
- A Lakeflow pipeline reads the topic with Structured Streaming, writes raw events to a **bronze** Delta table, the bucket aggregates to a **silver** table, and training features to a **gold** table: the common "medallion" layering.
- Training runs as a scheduled job with MLflow autologging, registering `fraud-lgbm` in Unity Catalog with `champion` and `challenger` aliases (Unity Catalog's registry uses aliases exactly as Chapter 16 described).
- Online features are published to Databricks' **online feature store** (a low-latency store kept in sync with the Delta tables), and the model is deployed to a **Model Serving** endpoint, which can also mirror traffic for shadow comparisons.

Every concept carries over. What changes is how much infrastructure you write yourself.

### Getting started with the Free Edition

Databricks **Free Edition** (launched in 2025, replacing the old Community Edition) gives anyone a free, serverless workspace with usage quotas, enough to learn every building block above.

1. Open the [Free Edition documentation](https://docs.databricks.com/aws/en/getting-started/free-edition) and follow the sign-up link. Use a personal email; no credit card is needed.
2. Explore the left sidebar: **Workspace** (your files and notebooks), **Catalog** (Unity Catalog's data browser), **Jobs & Pipelines**, **Experiments** (MLflow), **SQL Editor**.
3. Create a notebook (**New → Notebook**), keep Python selected, and run:

```python
df = spark.range(1_000_000).withColumnRenamed("id", "n")
df.selectExpr("sum(n)", "avg(n)").show()
```

4. Generate this book's synthetic data on your laptop (`python -m fraud.paysim --rows 200000 --out data/tx.csv`), upload it through **Catalog → Add data → Create or modify table**, and save it as a Delta table.
5. Re-implement Chapter 8's exploration in PySpark and SQL: transactions by type, fraud rate by type, the largest transfers. Then try `DESCRIBE HISTORY` on your table and query an older version with `VERSION AS OF`.
6. Train a LightGBM model on your table in a notebook with `mlflow.autolog()` turned on, and find the run under **Experiments**. Register it and give it a `champion` alias.

[[video:761SQ9Hxbic|Databricks Tutorial: Free Edition with an End-to-End Data and AI Project|codebasics|English|long]]
[[video:SelEvwHQQ2Y|Databricks Tutorial for Beginners: Free Edition (20 Min)|First Principles Data Engineering|English|20 min]]
[[video:trJTgk8miw4|Learn Databricks for FREE (Step-by-Step Guide)|Data with Baraa|English|medium]]
[[video:vsYtLbTey7M|How to Set Up Databricks Free Edition|DataTez|English|short]]
[[video:6f0kORJQMdI|Databricks Free Edition Tutorial|The Data Master|English|medium]]

### Databricks certifications

[[cert:Databricks Certified Data Engineer Associate|Databricks|https://www.databricks.com/learn/certification/data-engineer-associate|The most popular Databricks exam: Spark SQL and PySpark, Delta Lake, Lakeflow pipelines and jobs, Unity Catalog. Start here for data engineering roles.]]
[[cert:Databricks Certified Associate Developer for Apache Spark|Databricks|https://www.databricks.com/learn/certification/apache-spark-developer-associate|Focused on the Spark DataFrame API and architecture, independent of the platform's extra features.]]
[[cert:Databricks Certified Machine Learning Associate|Databricks|https://www.databricks.com/learn/certification/machine-learning-associate|For ML engineering roles: feature engineering, training, MLflow tracking and registry on Databricks.]]

:::note Snowflake, BigQuery and Microsoft Fabric
Databricks has strong competitors. **Snowflake** started as a cloud data warehouse and now does much the same; **Google BigQuery** and **Microsoft Fabric** are the cloud providers' platforms. The concepts in this book (columnar files, distributed SQL, streaming, model registries) apply to all of them. Learn one deeply and the others become a matter of syntax.
:::

## The wider ecosystem, part by part

For each part of our platform, here is what you will meet next in industry.

| Area | In this book | What to learn next |
|---|---|---|
| Event streaming | Redpanda, Kafka producer and consumer | **Schema Registry** with Avro or Protobuf (typed, versioned messages); **Kafka Connect** (moving data in and out without code); **Debezium** (change data capture from databases); managed Kafka (Confluent Cloud, Amazon MSK) |
| Stream processing | Spark Structured Streaming | **Apache Flink** (true event-at-a-time streaming, very low latency, the main alternative to Spark for streaming); **Kafka Streams** and **ksqlDB** (processing inside Kafka) |
| Feature serving | Redis + hand-written definitions | **Feast** (open-source feature store), Tecton, Hopsworks, Databricks feature tables |
| Batch data | pandas, Parquet | **dbt** (SQL transformations as tested, versioned code), **Polars** and **DuckDB** (very fast single-machine analytics), Delta Lake and **Apache Iceberg** (open table formats) |
| Orchestration | Compose `depends_on`, Kubernetes Jobs | **Apache Airflow**, **Dagster**, **Prefect** (scheduled pipelines with dependencies, retries, backfills) |
| Modelling | LightGBM | **XGBoost** and **CatBoost** (sister libraries), **scikit-learn** pipelines, **Optuna** (hyperparameter search), **SHAP** (explaining individual predictions, important for regulated decisions like fraud) |
| ML monitoring | shadow metrics in Prometheus | data and prediction **drift** detection (Evidently, NannyML), label-delay aware evaluation |
| Serving | FastAPI + uvicorn | **BentoML**, **KServe**, **Ray Serve**, **NVIDIA Triton**; ONNX for portable models |
| Infrastructure | Docker, kind, Kustomize | **Helm** (packaged Kubernetes apps), **Terraform** or OpenTofu (cloud infrastructure as code), **Argo CD** or Flux (GitOps: the cluster follows a git repository) |
| Observability | Prometheus, Grafana | **Alertmanager**, **OpenTelemetry** (one standard for metrics, logs and traces), **Loki** (logs) and **Tempo** or Jaeger (traces) |
| Cloud | your laptop | one of AWS, Azure or GCP in depth: managed Kubernetes (EKS, AKS, GKE), object storage, IAM |

Do not try to learn all of this. Pick by the role you want (below) and by what your team uses.

## Projects to build on this platform

The best way to make this knowledge permanent is to change the platform. Each of these is a weekend or two, and each makes a strong portfolio story ("I extended a real-time fraud platform by...").

1. **Alert routing.** The platform already has tested Prometheus alerting rules (Chapter 22). Add Alertmanager to Compose and Kubernetes, route `severity: page` alerts to a Slack webhook and `ticket` alerts to email, and add an inhibition rule so `ChampionModelMissing` silences the error-rate alert it causes.
2. **A new feature, end to end.** Add "distinct receivers per sender in the last hour" (Chapter 12's exercise): extend `features.py` on both paths, the Spark job and Redis sink, keep `test_offline_matches_online` green, retrain, compare PR-AUC in MLflow, and ship it as a challenger.
3. **Reason codes.** `/score?explain=true` already returns the top SHAP drivers (Chapter 17). Map them to analyst-friendly reason codes ("account drained", "new payee velocity"), publish them with each score on the `scores` topic, and add a Grafana panel of the most common reasons among flagged payments.
4. **Delayed labels.** Write a small Spark or pandas job that reads the `scores` topic, joins the labels, and computes daily precision and recall per model version: the evaluation that shadow mode cannot give (Chapter 18).
5. **Schema Registry.** Switch the `transactions` topic from JSON to Avro with Redpanda's built-in schema registry, and see what happens when the producer adds a field.
6. **Flink port.** Re-implement the feature job in Apache Flink (PyFlink) and compare freshness and resource use with Spark.
7. **GitOps deploy.** Install Argo CD in the kind cluster and make it deploy `k8s/` from your fork, so that merging a change to the manifests deploys it.
8. **Cloud deployment.** Deploy the Kubernetes manifests to a managed cluster (EKS, AKS or GKE free tier credits), with images from GHCR and Terraform for the cluster itself. Tear it down afterwards to avoid costs.
9. **Real data.** Train on the public PaySim dataset from Kaggle (`--data` accepts its CSV) and compare the results with the synthetic data's.

## Learning paths by role

| If you want to become... | Go deeper in | Then learn | Certifications, in order |
|---|---|---|---|
| **Data engineer** | Chapters 8 to 12 | SQL to an advanced level, dbt, Airflow or Dagster, Delta Lake or Iceberg, Databricks or Snowflake, one cloud | Databricks Data Engineer Associate → Confluent CCDAK → a cloud data engineer certification |
| **ML engineer / MLOps** | Chapters 13 to 19 | scikit-learn pipelines, feature stores, model serving frameworks, drift monitoring, Kubernetes in depth | Databricks ML Associate → AWS ML Engineer Associate → CKAD |
| **Platform / DevOps / SRE** | Chapters 2, 3, 20 to 23 | Linux and networking in depth, Terraform, Helm, Argo CD, OpenTelemetry, one cloud | KCNA → CKAD or CKA → Prometheus Certified Associate → GitHub Actions |
| **Backend engineer** | Chapters 5, 6, 17, 19 | databases (PostgreSQL), caching patterns, API design, testing, concurrency | PCAP → a cloud developer certification |

### Every certification mentioned in this book

| Certification | Issuer | Chapter |
|---|---|---|
| [PCEP / PCAP](https://pythoninstitute.org/pcap) | Python Institute | 5, 6, 17 |
| [Linux Foundation Certified System Administrator (LFCS)](https://training.linuxfoundation.org/certification/linux-foundation-certified-sysadmin-lfcs/) | The Linux Foundation | 2 |
| [GitHub certifications (Foundations, Actions GH-200)](https://docs.github.com/en/get-started/showcase-your-expertise-with-github-certifications/about-github-certifications) | GitHub | 4, 23 |
| [Confluent Certified Developer for Apache Kafka (CCDAK)](https://www.confluent.io/certification/) | Confluent | 10 |
| [Databricks Associate Developer for Apache Spark](https://www.databricks.com/learn/certification/apache-spark-developer-associate) | Databricks | 11 |
| [Databricks Data Engineer Associate](https://www.databricks.com/learn/certification/data-engineer-associate) | Databricks | 11, 24 |
| [Redis Certified Developer](https://redis.io/university/certification/) | Redis | 12 |
| [Databricks Machine Learning Associate](https://www.databricks.com/learn/certification/machine-learning-associate) | Databricks | 13 to 16 |
| [AWS Certified Machine Learning Engineer, Associate](https://aws.amazon.com/certification/certified-machine-learning-engineer-associate/) | AWS | 13, 16, 18 |
| [Docker Certified Associate](https://training.mirantis.com/certification/dca-certification-exam/) | Mirantis | 20 |
| [Kubernetes and Cloud Native Associate (KCNA)](https://www.cncf.io/training/certification/kcna/) | CNCF | 21 |
| [Certified Kubernetes Application Developer (CKAD)](https://training.linuxfoundation.org/certification/certified-kubernetes-application-developer-ckad/) | CNCF | 21 |
| [Prometheus Certified Associate (PCA)](https://training.linuxfoundation.org/certification/prometheus-certified-associate/) | CNCF | 22 |

:::key A word on certifications
A certificate proves you studied; a project proves you can build. Employers weigh the second more. The most effective combination is one or two certifications that match your target role, plus a public repository where you extended a real system, like this one, and can explain every decision in it. You now can.
:::

## How to keep learning

- **Read the source.** Every tool in this book is open source. When documentation is unclear, the code is the truth; you can now read most of the Python parts.
- **Read engineering blogs.** Uber, Stripe, Netflix, Airbnb, LinkedIn and DoorDash publish detailed write-ups of their streaming, feature store and ML platform designs. You will recognise the patterns.
- **Write it down.** Explaining what you built, in a blog post or a README, is the fastest way to find the gaps in your understanding.
- **Teach someone.** Hand this book and this repository to the next curious engineer, and walk them through Chapter 1.

## Summary

- Databricks is a managed lakehouse: Spark, Delta Lake, Unity Catalog, Lakeflow jobs and pipelines, managed MLflow and serving. Its Free Edition is the easiest way to practise, and its associate certifications are widely requested.
- Every part of this platform has a richer industrial counterpart: Schema Registry and Flink for streams, Feast for features, Airflow and dbt for batch, Helm, Terraform and Argo CD for infrastructure, OpenTelemetry for observability.
- Extending this platform is the best next step; nine project ideas above.
- Choose a role, follow its path, and pair one or two certifications with a project you can explain end to end.

## Watch

[[video:LKCVKw9CzFo|100+ Linux Things you Need to Know|Fireship|English|12 min]]
[[video:kcu4NanMOWU|Apache Spark Crash Course|DataWorks Summit|English|long]]
[[video:RBSGKlAvoiM|Data Structures Easy to Advanced Course|freeCodeCamp.org|English|8 hours]]

## Exercises

:::exercise Map the platform to Databricks
For each component of our platform, name the Databricks feature that would replace or host it: Spark feature job, training script, MLflow server, Redis feature store, FastAPI service, GitHub Actions training job.
???
Spark feature job → a Lakeflow Spark Declarative Pipeline (or a streaming job) writing Delta tables. Training script → a notebook or Python script run as a Lakeflow Job. MLflow server → Databricks' managed MLflow with the registry in Unity Catalog. Redis feature store → the online feature store (feature serving). FastAPI service → a Model Serving endpoint. GitHub Actions training job → a scheduled Lakeflow Job (GitHub Actions can still trigger it and run tests, for example with Databricks Asset Bundles).
:::

:::exercise Choose your next tool
Your team asks you to make sure a producer change can never break the Spark job by renaming a field. Which tool from this chapter addresses that, and how?
???
A **Schema Registry** with a compatibility rule (for example BACKWARD). Producers register each new schema version; the registry rejects changes that would break existing consumers, such as removing or renaming a field that readers depend on. Messages carry a schema ID, and consumers deserialise with the right version.
:::

:::exercise Plan your next three months
Write down: your target role, the two chapters of this book you will revisit, the one extension project you will build, and the one certification you will take. Put a date next to each.
???
There is no single right answer. A good plan is specific and small: for example, "Data engineer. Revisit Chapters 10 and 11. Build project 4 (delayed-label evaluation) using Delta tables on Databricks Free Edition by the end of next month. Take the Databricks Data Engineer Associate exam six weeks after that."
:::
