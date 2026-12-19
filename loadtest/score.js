// k6 load test for POST /score. Generate payloads first: python loadtest/make_payloads.py
import http from "k6/http";
import { check } from "k6";
import { SharedArray } from "k6/data";

const payloads = new SharedArray("tx", () => JSON.parse(open("./payloads.json")));
const BASE_URL = __ENV.BASE_URL || "http://localhost:8000";

export const options = {
  discardResponseBodies: true,
  scenarios: {
    score: {
      executor: "constant-arrival-rate",
      rate: Number(__ENV.RATE || 500),
      timeUnit: "1s",
      duration: __ENV.DURATION || "2m",
      preAllocatedVUs: Number(__ENV.VUS || 100),
      maxVUs: Number(__ENV.MAX_VUS || 400),
    },
  },
  thresholds: {
    http_req_failed: ["rate<0.001"],
    http_req_duration: ["p(95)<100"],
  },
  summaryTrendStats: ["avg", "med", "p(90)", "p(95)", "p(99)", "max"],
};

export default function () {
  const tx = Object.assign({}, payloads[Math.floor(Math.random() * payloads.length)]);
  tx.ts = Date.now() / 1000;
  tx.tx_id = `k6-${__VU}-${__ITER}`;
  // Fresh account ids: replaying a small sample at high rate would otherwise turn
  // every account into a high-velocity outlier. This test measures serving latency.
  tx.name_orig = `${tx.name_orig}.k6.${__VU}.${__ITER}`;
  tx.name_dest = `${tx.name_dest}.k6.${__VU}.${__ITER}`;
  const res = http.post(`${BASE_URL}/score`, JSON.stringify(tx), {
    headers: Object.assign(
      { "Content-Type": "application/json" },
      __ENV.SCORING_API_KEY ? { Authorization: `Bearer ${__ENV.SCORING_API_KEY}` } : {},
    ),
  });
  check(res, { "status 200": (r) => r.status === 200 });
}
