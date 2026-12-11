/* Histogram buckets to percentiles: latencies are observed into cumulative buckets; histogram_quantile interpolates the estimate, compared with the true percentile. */
Sim.register("prometheus", {
  title: "From histogram buckets to p95",
  intro: "Each request's latency is counted into buckets (le = 'less than or equal'). Prometheus never sees individual latencies, only these cumulative counts. histogram_quantile estimates p95 by finding the bucket where 95% of the count is reached and interpolating inside it. Compare its estimate with the true p95.",
  mount: function (body) {
    var S = Sim.s;
    var svg = Sim.svg(860, 320);
    var stats = Sim.stats([["n", "Requests observed"], ["est", "histogram_quantile(0.95)"], ["true", "True p95"], ["err", "Estimation error"]]);
    var PROJECT = [0.001, 0.0025, 0.005, 0.0075, 0.01, 0.015, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 1.0];
    var COARSE = [0.005, 0.05, 0.5, 1.0];
    var buckets = PROJECT, load = "normal", obs = [], playing = true, acc = 0, rnd = Sim.rng(3);
    function sample() {
      var g = Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
      var base = load === "normal" ? Math.exp(Math.log(0.012) + 0.55 * g) : Math.exp(Math.log(0.035) + 0.8 * g);
      if (rnd() < 0.02) base *= 3;
      return Math.min(base, 2);
    }
    function reset() { obs = []; draw(); }
    function counts() {
      return buckets.map(function (le) { return obs.filter(function (v) { return v <= le; }).length; }).concat([obs.length]);
    }
    function estimate(c) {
      var n = obs.length; if (!n) return null;
      var rank = 0.95 * n, i = 0;
      while (i < c.length && c[i] < rank) i++;
      if (i >= buckets.length) return buckets[buckets.length - 1];
      var lo = i ? buckets[i - 1] : 0, clo = i ? c[i - 1] : 0, hi = buckets[i];
      return lo + (hi - lo) * (rank - clo) / Math.max(1, c[i] - clo);
    }
    function draw() {
      while (svg.firstChild) svg.removeChild(svg.firstChild);
      var c = counts(), n = obs.length, labels = buckets.map(function (b) { return b < 0.01 ? (b * 1000) + "ms" : b < 1 ? (b * 1000) + "ms" : b + "s"; }).concat(["+Inf"]);
      var X0 = 60, X1 = 840, W = (X1 - X0) / c.length, Y0 = 250, Y1 = 40;
      S("text", { x: X0, y: 24, "font-size": 13, "font-weight": 700, fill: "#334155", text: "fraud_score_latency_seconds_bucket{le=...}   (cumulative counts)" }, svg);
      var rank = 0.95 * n;
      c.forEach(function (v, i) {
        var h = n ? (v / n) * (Y0 - Y1) : 0, x = X0 + i * W;
        S("rect", { x: x + 4, y: Y0 - h, width: W - 8, height: h, rx: 4, fill: v >= rank && (i === 0 || c[i - 1] < rank) ? "#d97706" : "#0284c7", opacity: 0.85 }, svg);
        S("text", { x: x + W / 2, y: Y0 + 16, "text-anchor": "middle", "font-size": 10, fill: "#475569", text: labels[i] }, svg);
        if (n) S("text", { x: x + W / 2, y: Y0 - h - 5, "text-anchor": "middle", "font-size": 9, fill: "#334155", text: v }, svg);
      });
      if (n) {
        var y95 = Y0 - 0.95 * (Y0 - Y1);
        S("line", { x1: X0, x2: X1, y1: y95, y2: y95, stroke: "#d97706", "stroke-dasharray": "5 4" }, svg);
        S("text", { x: X0 + 4, y: y95 - 5, "text-anchor": "start", "font-size": 11, "font-weight": 700, fill: "#b45309", text: "95% of requests" }, svg);
      }
      S("text", { x: 450, y: 290, "text-anchor": "middle", "font-size": 12, fill: "#334155", text: "amber bar = the bucket where the 95% line is crossed; the estimate is interpolated inside it" }, svg);
      var est = estimate(c), sorted = obs.slice().sort(function (a, b) { return a - b; }), tru = n ? sorted[Math.floor(0.95 * (n - 1))] : null;
      stats.set("n", Sim.fmt(n)); stats.set("est", est == null ? "-" : (est * 1000).toFixed(1) + " ms"); stats.set("true", tru == null ? "-" : (tru * 1000).toFixed(1) + " ms");
      stats.set("err", est == null ? "-" : ((est - tru) / tru * 100).toFixed(0) + "%");
    }
    var playBtn = Sim.button("Pause", function () { playing = !playing; playBtn.textContent = playing ? "Pause" : "Play"; });
    body.appendChild(Sim.h("div", { class: "sim-controls" }, [
      playBtn, Sim.button("Reset", reset),
      Sim.select("Buckets", [["project", "project's 13 buckets"], ["coarse", "4 coarse buckets"]], "project", function (v) { buckets = v === "project" ? PROJECT : COARSE; reset(); }),
      Sim.select("Load", [["normal", "normal (≈12 ms typical)"], ["heavy", "heavy (≈35 ms typical)"]], "normal", function (v) { load = v; reset(); })
    ]));
    body.appendChild(svg);
    body.appendChild(stats);
    body.appendChild(Sim.h("p", { class: "sim-note", text: "With the project's buckets the estimate is usually within roughly 10 to 30 percent of the truth, because it interpolates inside one bucket (for example 25 ms to 50 ms). Switch to 4 coarse buckets: the estimate can be off by a factor of several, because interpolation inside a 5 ms to 50 ms bucket is guesswork. Choose bucket boundaries around the numbers you care about." }));
    reset();
    Sim.loop(body, function (dt) { if (!playing || obs.length > 5000) return; acc += dt; if (acc > 0.03) { acc = 0; for (var i = 0; i < 6; i++) obs.push(sample()); draw(); } });
  }
});
