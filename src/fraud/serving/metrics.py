from prometheus_client import Counter, Gauge, Histogram

LATENCY_BUCKETS = (0.001, 0.0025, 0.005, 0.0075, 0.01, 0.015, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 1.0)

REQUESTS = Counter("fraud_score_requests_total", "Scoring requests", ["status"])
LATENCY = Histogram(
    "fraud_score_latency_seconds", "End-to-end scoring latency inside the service", buckets=LATENCY_BUCKETS
)
FEATURE_LATENCY = Histogram("fraud_feature_fetch_seconds", "Redis feature fetch latency", buckets=LATENCY_BUCKETS)
INFERENCE_LATENCY = Histogram(
    "fraud_model_inference_seconds",
    "Model inference latency",
    ["role"],
    buckets=(0.0001, 0.00025, 0.0005, 0.001, 0.0025, 0.005, 0.01, 0.025, 0.05),
)
PREDICTIONS = Counter("fraud_predictions_total", "Predictions by model role and decision", ["role", "decision"])
SCORE = Histogram(
    "fraud_score",
    "Distribution of model scores",
    ["role"],
    buckets=(0.001, 0.005, 0.01, 0.05, 0.1, 0.25, 0.5, 0.75, 0.9, 0.99),
)
SHADOW_COMPARISONS = Counter("fraud_shadow_comparisons_total", "Events scored by both champion and challenger")
SHADOW_DISAGREEMENTS = Counter(
    "fraud_shadow_disagreements_total", "Events where champion and challenger decisions differ", ["champion_decision"]
)
SHADOW_SCORE_DELTA = Histogram(
    "fraud_shadow_score_abs_delta",
    "Absolute score difference, challenger vs champion",
    buckets=(0.001, 0.005, 0.01, 0.05, 0.1, 0.25, 0.5, 1.0),
)
MODEL_INFO = Gauge(
    "fraud_model_info", "Loaded model version per role", ["role", "version"], multiprocess_mode="livemax"
)
EVENT_AGE = Histogram(
    "fraud_event_age_seconds",
    "Time from the transaction's event time to its scoring: queueing in Kafka plus the bridge",
    buckets=(0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0, 10.0, 30.0, 60.0, 300.0),
)
BATCH_LATENCY = Histogram(
    "fraud_batch_latency_seconds",
    "Latency of a whole /score/batch call inside the service",
    buckets=(0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5),
)
FEATURE_AGE = Gauge(
    "fraud_feature_age_seconds",
    "Seconds since the streaming job last wrote features to Redis",
    multiprocess_mode="livemin",
)
