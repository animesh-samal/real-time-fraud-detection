"""Write a sample of synthetic transactions for the k6 load test."""

import argparse
import json
from pathlib import Path

from fraud import paysim

p = argparse.ArgumentParser()
p.add_argument("--n", type=int, default=20_000)
p.add_argument("--out", default=str(Path(__file__).with_name("payloads.json")))
a = p.parse_args()
df = paysim.generate(n=max(a.n, 10_000), seed=11).sample(a.n, random_state=0).drop(columns=["is_fraud", "step"])
Path(a.out).write_text(json.dumps(df.to_dict("records")))
print(f"wrote {a.n} payloads -> {a.out}")
