/* Queueing knee: random arrivals into a pool of workers. Left: live queue. Right: p95 latency against arrival rate from a quick simulation. */
Sim.register("latency", {
  title: "The queueing knee",
  intro: "Payments arrive at random moments and are served by a fixed number of workers, each taking about 8 ms on average. Raise the arrival rate and watch the queue. The chart on the right shows p95 latency for every rate: flat, flat, then a cliff.",
  mount: function (body) {
    var S = Sim.s, SERVICE = 8;
    var svg = Sim.svg(860, 330);
    var stats = Sim.stats([["util", "Utilisation"], ["p50", "p50"], ["p95", "p95"], ["p99", "p99"]]);
    var workers = 4, rate = 300, curve = [], live, rnd = Sim.rng(5);
    function expo(mean) { return -Math.log(1 - rnd()) * mean; }
    function simulate(rps, c, n) {
      var r = Sim.rng(17), free = [], lat = [], t = 0, i;
      for (i = 0; i < c; i++) free.push(0);
      for (i = 0; i < n; i++) {
        t += -Math.log(1 - r()) * (1000 / rps);
        var k = 0; for (var j = 1; j < c; j++) if (free[j] < free[k]) k = j;
        var start = Math.max(t, free[k]), svc = -Math.log(1 - r()) * SERVICE;
        free[k] = start + svc; lat.push(free[k] - t);
      }
      lat.sort(function (a, b) { return a - b; });
      function q(p) { return lat[Math.floor(p * (lat.length - 1))]; }
      return { p50: q(0.5), p95: q(0.95), p99: q(0.99) };
    }
    var capacity = function () { return workers * 1000 / SERVICE; };
    function buildCurve() {
      curve = [];
      var cap = capacity();
      for (var x = 0.05; x <= 0.985; x += 0.025) { var rps = x * cap; curve.push({ rps: rps, p95: simulate(rps, workers, 6000).p95 }); }
    }
    function reset() { live = { t: 0, next: 0, queue: [], busy: [], done: [] }; for (var i = 0; i < workers; i++) live.busy.push(null); }
    function update() {
      var st = simulate(rate, workers, 20000), u = rate / capacity();
      stats.set("util", (u * 100).toFixed(0) + "%" + (u >= 1 ? " (overloaded)" : ""));
      stats.set("p50", st.p50.toFixed(1) + " ms"); stats.set("p95", st.p95.toFixed(1) + " ms"); stats.set("p99", st.p99.toFixed(1) + " ms");
      update.st = st;
    }
    function tick(dt) {
      var ms = dt * 1000 * 0.12; /* slow motion: 0.12 simulated ms per real ms */
      live.t += ms;
      while (live.next <= live.t) { live.queue.push({ arr: live.next }); live.next += expo(1000 / rate); }
      for (var i = 0; i < workers; i++) {
        var b = live.busy[i];
        if (b && b.end <= live.t) { live.done.push({ lat: b.end - b.arr, at: live.t }); live.busy[i] = null; }
        if (!live.busy[i] && live.queue.length) { var j = live.queue.shift(); live.busy[i] = { arr: j.arr, end: Math.max(live.t, j.arr) + expo(SERVICE) }; }
      }
      if (live.queue.length > 200) live.queue.splice(0, live.queue.length - 200);
      draw();
    }
    function draw() {
      while (svg.firstChild) svg.removeChild(svg.firstChild);
      S("text", { x: 20, y: 22, "font-size": 13, "font-weight": 700, fill: "#334155", text: "Live (slow motion)" }, svg);
      S("text", { x: 20, y: 50, "font-size": 11, fill: "#64748b", text: "queue: " + live.queue.length + " waiting" }, svg);
      live.queue.slice(0, 48).forEach(function (q, k) {
        var col = k % 12, row = Math.floor(k / 12);
        S("rect", { x: 236 - col * 18, y: 64 + row * 18, width: 14, height: 14, rx: 3, fill: "#d97706" }, svg);
      });
      if (live.queue.length > 48) S("text", { x: 20, y: 150, "font-size": 11, fill: "#d97706", "font-weight": 700, text: "+" + (live.queue.length - 48) + " more" }, svg);
      for (var i = 0; i < workers; i++) {
        var y = 64 + i * (200 / workers), h = Math.min(40, 200 / workers - 6), b = live.busy[i];
        S("rect", { x: 270, y: y, width: 110, height: h, rx: 8, fill: b ? "#0d9488" : "#e2e8f0" }, svg);
        S("text", { x: 325, y: y + h / 2 + 4, "text-anchor": "middle", "font-size": 11, "font-weight": 700, fill: b ? "#fff" : "#64748b", text: "worker " + (i + 1) + (b ? " busy" : " idle") }, svg);
      }
      S("text", { x: 20, y: 300, "font-size": 11, fill: "#64748b", text: "arrivals " + rate + "/s · capacity ≈ " + Math.round(capacity()) + "/s" }, svg);
      /* curve */
      var X0 = 470, X1 = 840, Y0 = 280, Y1 = 40, cap = capacity(), maxY = 120;
      S("text", { x: X0, y: 22, "font-size": 13, "font-weight": 700, fill: "#334155", text: "p95 latency vs arrival rate" }, svg);
      S("rect", { x: X0, y: Y1, width: X1 - X0, height: Y0 - Y1, fill: "#f8fafc", stroke: "#e2e8f0" }, svg);
      function sx(r) { return X0 + r / cap * (X1 - X0); } function sy(v) { return Y0 - Math.min(v, maxY) / maxY * (Y0 - Y1); }
      S("rect", { x: sx(0.6 * cap), y: Y1, width: sx(0.75 * cap) - sx(0.6 * cap), height: Y0 - Y1, fill: "rgba(13,148,136,.10)" }, svg);
      S("text", { x: sx(0.675 * cap), y: Y1 + 14, "text-anchor": "middle", "font-size": 10, fill: "#0f766e", text: "plan here" }, svg);
      S("line", { x1: X0, x2: X1, y1: sy(100), y2: sy(100), stroke: "#e11d48", "stroke-dasharray": "5 4" }, svg);
      S("text", { x: X0 + 4, y: sy(100) - 4, "font-size": 10, fill: "#e11d48", text: "100 ms target" }, svg);
      var d = curve.map(function (p, k) { return (k ? "L" : "M") + sx(p.rps).toFixed(1) + " " + sy(p.p95).toFixed(1); }).join(" ");
      S("path", { d: d, fill: "none", stroke: "#4f46e5", "stroke-width": 3 }, svg);
      if (update.st && rate < cap) S("circle", { cx: sx(rate), cy: sy(update.st.p95), r: 7, fill: "#d97706", stroke: "#fff", "stroke-width": 2 }, svg);
      [0, 0.25, 0.5, 0.75, 1].forEach(function (f) { S("text", { x: sx(f * cap), y: Y0 + 16, "text-anchor": "middle", "font-size": 10, fill: "#64748b", text: Math.round(f * 100) + "%" }, svg); });
      S("text", { x: (X0 + X1) / 2, y: Y0 + 34, "text-anchor": "middle", "font-size": 11, fill: "#64748b", text: "utilisation (arrival rate ÷ capacity)" }, svg);
      [0, 50, 100].forEach(function (v) { S("text", { x: X0 - 6, y: sy(v) + 4, "text-anchor": "end", "font-size": 10, fill: "#64748b", text: v }, svg); });
    }
    var rateSlider = Sim.slider("Arrival rate", 50, 600, 10, rate, function (v) { rate = v; reset(); update(); }, function (v) { return v + "/s"; });
    body.appendChild(Sim.h("div", { class: "sim-controls" }, [
      rateSlider,
      Sim.select("Workers", [["2", "2"], ["4", "4"], ["8", "8"]], "4", function (v) { workers = Number(v); reset(); buildCurve(); update(); })
    ]));
    body.appendChild(svg);
    body.appendChild(stats);
    body.appendChild(Sim.h("p", { class: "sim-note", text: "With 4 workers (capacity about 500 per second), p95 stays low up to about 350 per second, then shoots past the target. Doubling the workers moves the whole cliff to the right: that is what the autoscaler does. Numbers come from a simple queueing model, not from the platform." }));
    buildCurve(); reset(); update();
    Sim.loop(body, tick);
  }
});
