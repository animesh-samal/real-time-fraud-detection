import pandas as pd
import pytest

from fraud import paysim


@pytest.fixture(scope="session")
def small_df() -> pd.DataFrame:
    # Dense: many events per account per day so rolling windows are non-trivial.
    return paysim.generate(n=60_000, n_steps=72, fraud_rate=0.01, seed=3)
