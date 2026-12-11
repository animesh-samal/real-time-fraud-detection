/* The whole platform in miniature: events flow producer -> Kafka -> (Spark -> Redis) and (bridge -> API). */
Sim.register("pipeline", {
  title: "One payment's journey through the platform",
  intro: "Each dot is a payment. Blue dots travel the feature path into Redis; the same event also travels the scoring path to the API, which reads Redis to score it. Red means flagged as fraud.",
  mount: function (body) {
    var W = 900, H = 360, S = Sim.s;
    var svg = Sim.svg(W, H);
    var nodes = {
      producer: { x: 70, y: 180, label: "Producer", sub: "PaySim replay", c: "#4f46e5" },
      kafka: { x: 230, y: 180, label: "Kafka", sub: "topic: transactions", c: "#0d9488" },
      spark: { x: 430, y: 85, label: "Spark", sub: "1-min buckets", c: "#0284c7" },
      redis: { x: 640, y: 85, label: "Redis", sub: "per-account totals", c: "#dc2626" },
      bridge: { x: 430, y: 275, label: "Bridge", sub: "Kafka to HTTP", c: "#7c3aed" },
      api: { x: 640, y: 275, label: "FastAPI", sub: "LightGBM score", c: "#e11d48" },
      out: { x: 825, y: 275, label: "Decision", sub: "scores topic", c: "#334155" }
    };
    var edges = [["producer", "kafka"], ["kafka", "spark"], ["spark", "redis"], ["kafka", "bridge"], ["bridge", "api"], ["api", "out"]];
    edges.forEach(function (e) {
      var a = nodes[e[0]], b = nodes[e[1]];
      S("line", { x1: a.x, y1: a.y, x2: b.x, y2: b.y, stroke: "#cbd5e1", "stroke-width": 3, "stroke-dasharray": "6 6" }, svg);
    });
    // Redis read by API
    S("line", { x1: nodes.redis.x, y1: nodes.redis.y + 34, x2: nodes.api.x, y2: nodes.api.y - 34, stroke: "#fca5a5", "stroke-width": 3, "stroke-dasharray": "3 5" }, svg);
    S("text", { x: nodes.redis.x + 10, y: 185, "font-size": 12, fill: "#dc2626", text: "API reads features" }, svg);
    var dotLayer = S("g", {}, svg);
    Object.keys(nodes).forEach(function (k) {
      var n = nodes[k];
      var g = S("g", { transform: "translate(" + n.x + " " + n.y + ")" }, svg);
      S("rect", { x: -62, y: -32, width: 124, height: 64, rx: 14, fill: "#fff", stroke: n.c, "stroke-width": 2.5 }, g);
      S("text", { y: -4, "text-anchor": "middle", "font-size": 15, "font-weight": 700, fill: n.c, text: n.label }, g);
      S("text", { y: 15, "text-anchor": "middle", "font-size": 11, fill: "#64748b", text: n.sub }, g);
      n.g = g;
    });
    var batchFlash = S("rect", { x: nodes.spark.x - 62, y: nodes.spark.y - 32, width: 124, height: 64, rx: 14, fill: "#0284c7", opacity: 0 }, svg);
    body.appendChild(svg);

    var rate = 6, playing = true, t = 0, nextBatch = 2, produced = 0, scored = 0, flagged = 0;
    var redis = {}; // account -> [timestamps]
    var pendingSpark = [];
    var dots = [];
    var rnd = Sim.rng(7);
    var log = Sim.log();
    var stats = Sim.stats([["p", "Produced"], ["s", "Scored"], ["f", "Flagged"], ["lag", "Spark batch in"]]);

    function path(keys) { return keys.map(function (k) { return nodes[k]; }); }
    function spawn(tx) {
      produced++;
      [["kafka", "spark"], ["kafka", "bridge", "api", "out"]].forEach(function (route, i) {
        var dot = { tx: tx, pts: path(["producer"].concat(route)), seg: 0, p: 0, speed: i ? 1.6 : 1.4, kind: i ? "score" : "feat" };
        dot.el = S("circle", { r: i ? 6 : 5, fill: i ? "#4f46e5" : "#0ea5e9", opacity: i ? 1 : 0.8 }, dotLayer);
        dots.push(dot);
      });
    }
    function legit() {
      var acct = "C" + Math.floor(rnd() * 9000 + 1000);
      var types = ["PAYMENT", "PAYMENT", "CASH_IN", "CASH_OUT", "TRANSFER"];
      var type = types[Math.floor(rnd() * types.length)];
      var amount = Math.round(Math.exp(5 + rnd() * 3));
      return { acct: acct, type: type, amount: amount, drain: rnd() < 0.04, t: t };
    }
    function score(tx) {
      var hist = (redis[tx.acct] || []).filter(function (ts) { return ts > tx.t - 60 && ts < tx.t; }).length;
      var s = 0.02 + (tx.type === "TRANSFER" ? 0.08 : 0) + (tx.drain ? 0.25 : 0) + Math.min(0.6, hist * 0.2);
      if (tx.type === "TRANSFER" && hist >= 1) s += 0.12;
      return { s: Math.min(0.99, s), hist: hist };
    }
    function arrive(dot) {
      var tx = dot.tx;
      if (dot.kind === "feat") {
        pendingSpark.push(tx);
      } else {
        var r = score(tx);
        scored++;
        var bad = r.s >= 0.5;
        if (bad) flagged++;
        log.add(tx.acct + "  " + tx.type.padEnd(8) + " " + String(tx.amount).padStart(7) + "  recent=" + r.hist + "  score=" + r.s.toFixed(2) + (bad ? "  FRAUD" : "  ok"), bad ? "bad" : (tx.burst ? "hi" : "dim"));
      }
    }
    function tick(dt) {
      if (!playing) return;
      t += dt;
      if (rnd() < rate * dt) spawn(legit());
      nextBatch -= dt;
      if (nextBatch <= 0) {
        nextBatch = 2;
        if (pendingSpark.length) {
          pendingSpark.forEach(function (tx) { (redis[tx.acct] = redis[tx.acct] || []).push(tx.t); });
          batchFlash.setAttribute("opacity", 0.25);
          var n = pendingSpark.length;
          pendingSpark = [];
          var pulse = S("circle", { cx: nodes.spark.x, cy: nodes.spark.y, r: 8, fill: "#0284c7" }, dotLayer);
          dots.push({ pulse: pulse, p: 0, n: n });
        }
      }
      batchFlash.setAttribute("opacity", Math.max(0, Number(batchFlash.getAttribute("opacity")) - dt));
      dots = dots.filter(function (d) {
        if (d.pulse) {
          d.p += dt * 1.5;
          var x = nodes.spark.x + (nodes.redis.x - nodes.spark.x) * Math.min(1, d.p);
          d.pulse.setAttribute("cx", x);
          if (d.p >= 1) { d.pulse.remove(); return false; }
          return true;
        }
        var a = d.pts[d.seg], b = d.pts[d.seg + 1];
        var len = Math.hypot(b.x - a.x, b.y - a.y);
        d.p += (d.speed * 160 * dt) / len;
        if (d.p >= 1) {
          d.seg++; d.p = 0;
          if (d.kind === "score" && d.pts[d.seg] === nodes.api) {
            var r = score(d.tx);
            d.el.setAttribute("fill", r.s >= 0.5 ? "#e11d48" : "#10b981");
          }
          if (d.seg >= d.pts.length - 1) { arrive(d); d.el.remove(); return false; }
          a = d.pts[d.seg]; b = d.pts[d.seg + 1];
        }
        d.el.setAttribute("cx", a.x + (b.x - a.x) * d.p);
        d.el.setAttribute("cy", a.y + (b.y - a.y) * d.p + (d.kind === "feat" ? -6 : 6));
        return true;
      });
      stats.set("p", produced); stats.set("s", scored); stats.set("f", flagged);
      stats.set("lag", nextBatch.toFixed(1) + " s");
    }
    var playBtn = Sim.button("Pause", function () { playing = !playing; playBtn.textContent = playing ? "Pause" : "Play"; });
    var burst = Sim.button("Inject a fraud burst", function () {
      var acct = "C" + Math.floor(rnd() * 900 + 100) + "-victim";
      log.add("--- account takeover on " + acct + ": four transfers in quick succession ---", "hi");
      [0, 1, 2, 3].forEach(function (i) {
        setTimeout(function () {
          spawn({ acct: acct, type: "TRANSFER", amount: [42000, 61000, 55000, 22000][i], drain: i === 3, t: t, burst: true });
        }, i * 2600);
      });
    }, true);
    var controls = Sim.h("div", { class: "sim-controls" }, [playBtn, burst, Sim.slider("Events per second", 1, 20, 1, rate, function (v) { rate = v; })]);
    body.insertBefore(controls, svg);
    body.appendChild(stats);
    body.appendChild(log);
    body.appendChild(Sim.h("p", { class: "sim-note", text: "Spark writes in micro-batches (every 2 s here, every 5 s on the real platform), so a burst's first event can reach the API before its own history is in Redis. The real model uses the same idea with 21 features." }));
    for (var i = 0; i < 8; i++) spawn(legit());
    Sim.loop(body, tick);
  }
});
