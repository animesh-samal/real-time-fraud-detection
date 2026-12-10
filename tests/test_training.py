import numpy as np

from fraud.training.train import precision_at_recall, train


def test_precision_at_recall():
    y = np.array([0, 0, 1, 0, 1, 1, 0, 1])
    p = np.array([0.1, 0.2, 0.9, 0.3, 0.8, 0.35, 0.7, 0.95])
    prec, thr = precision_at_recall(y, p, 0.75)
    assert thr == 0.8 and prec == 1.0
    prec, thr = precision_at_recall(y, p, 1.0)
    assert thr == 0.35 and prec == 0.8


def test_train_small(small_df):
    booster, result, info = train(small_df, "baseline", 0.8, num_rounds=100)
    assert booster.num_feature() == 21
    assert 0 < result.precision_at_recall <= 1 and result.roc_auc > 0.8
    assert info["imbalance_ratio"] > 10
