/* Tumbling windows, out-of-order arrival, and a watermark that finalises windows and drops late events. */
Sim.register("windows", {
  title: "Windows and watermarks",
  intro: "Events are placed by their event time. They arrive in processing order, some of them late. The watermark trails the latest event time seen by the allowed delay. Windows behind it are finalised and their state freed; events that arrive behind it are dropped.",
  mount: function (body) {
    var S = Sim.s, W = 2, T = 20, delay = 3, speed = 1;
    var svg = Sim.svg(860, 300);
    var stats = Sim.stats([["count", "Events counted"], ["drop", "Late events dropped"], ["state", "Windows held in state"], ["wm", "Watermark (event time)"]]);
    var events, clock, maxSeen, playing = true;
    function reset() {
      var rnd = Sim.rng(Math.floor(Math.random() * 1e6));
      events = [];
      for (var i = 0; i < 46; i++) {
        var e = rnd() * T;
        var late = rnd() < 0.18;
        var lag = late ? 2 + rnd() * 6 : rnd() * 0.8;
        events.push({ e: e, a: e + lag, state: "pending", y: 0 });
      }
      events.sort(function (a, b) { return a.a - b.a; });
      clock = 0; maxSeen = 0;
      draw();
    }
    var x0 = 50, x1 = 830, sx = function (t) { return x0 + (t / T) * (x1 - x0); };
    function draw() {
      while (svg.firstChild) svg.removeChild(svg.firstChild);
      var wm = maxSeen - delay;
      var stack = {};
      var counted = 0, dropped = 0;
      events.forEach(function (ev) { if (ev.state === "counted") counted++; if (ev.state === "dropped") dropped++; });
      var openWins = 0;
      for (var w = 0; w < T / W; w++) {
        var start = w * W, end = start + W;
        var final = end <= wm, has = events.some(function (ev) { return ev.state === "counted" && ev.e >= start && ev.e < end; });
        if (has && !final) openWins++;
        S("rect", { x: sx(start) + 1, y: 30, width: sx(end) - sx(start) - 2, height: 200, rx: 6, fill: final ? "#e2e8f0" : "#ecfeff", stroke: final ? "#cbd5e1" : "#99f6e4" }, svg);
        S("text", { x: (sx(start) + sx(end)) / 2, y: 22, "text-anchor": "middle", "font-size": 11, fill: final ? "#64748b" : "#0f766e", "font-weight": 700, text: final ? "final ✓" : "open" }, svg);
        var n = events.filter(function (ev) { return ev.state === "counted" && ev.e >= start && ev.e < end; }).length;
        S("text", { x: (sx(start) + sx(end)) / 2, y: 248, "text-anchor": "middle", "font-size": 12, fill: "#334155", text: "count " + n }, svg);
      }
      events.forEach(function (ev) {
        if (ev.state === "pending") return;
        var col = Math.floor(ev.e / W);
        stack[col] = (stack[col] || 0) + 1;
        var y = 222 - stack[col] * 13;
        if (ev.state === "dropped") {
          S("text", { x: sx(ev.e), y: y + 4, "text-anchor": "middle", "font-size": 14, "font-weight": 800, fill: "#e11d48", text: "×" }, svg);
        } else {
          S("circle", { cx: sx(ev.e), cy: y, r: 5, fill: ev.a - ev.e > 1.5 ? "#d97706" : "#0d9488" }, svg);
        }
      });
      if (wm > 0) {
        S("line", { x1: sx(wm), x2: sx(wm), y1: 26, y2: 236, stroke: "#4f46e5", "stroke-width": 3 }, svg);
        S("text", { x: sx(wm) + 4, y: 44, "font-size": 11, fill: "#4f46e5", "font-weight": 700, text: "watermark" }, svg);
      }
      S("line", { x1: sx(Math.min(maxSeen, T)), x2: sx(Math.min(maxSeen, T)), y1: 26, y2: 236, stroke: "#94a3b8", "stroke-dasharray": "4 4" }, svg);
      S("text", { x: sx(Math.min(maxSeen, T)) + 4, y: 60, "font-size": 11, fill: "#64748b", text: "latest event seen" }, svg);
      for (var t = 0; t <= T; t += 2) S("text", { x: sx(t), y: 268, "text-anchor": "middle", "font-size": 11, fill: "#64748b", text: t + " min" }, svg);
      S("text", { x: 430, y: 290, "text-anchor": "middle", "font-size": 12, fill: "#334155", text: "event time  ·  teal = on time, amber = arrived late but counted, red × = dropped" }, svg);
      stats.set("count", counted); stats.set("drop", dropped); stats.set("state", openWins);
      stats.set("wm", wm > 0 ? wm.toFixed(1) + " min" : "-");
    }
    function tick(dt) {
      if (!playing) return;
      clock += dt * speed * 1.2;
      var changed = false;
      events.forEach(function (ev) {
        if (ev.state === "pending" && ev.a <= clock) {
          var wm = maxSeen - delay;
          ev.state = ev.e < wm ? "dropped" : "counted";
          maxSeen = Math.max(maxSeen, ev.e);
          changed = true;
        }
      });
      if (changed) draw();
      if (clock > T + 9) reset();
    }
    var playBtn = Sim.button("Pause", function () { playing = !playing; playBtn.textContent = playing ? "Pause" : "Play"; });
    body.appendChild(Sim.h("div", { class: "sim-controls" }, [
      playBtn, Sim.button("Restart with new events", reset),
      Sim.slider("Allowed delay (watermark)", 0, 8, 0.5, delay, function (v) { delay = v; reset(); }, function (v) { return v + " min"; }),
      Sim.slider("Speed", 0.5, 4, 0.5, speed, function (v) { speed = v; }, function (v) { return v + "×"; })
    ]));
    body.appendChild(svg);
    body.appendChild(stats);
    body.appendChild(Sim.h("p", { class: "sim-note", text: "Set the delay to 0: almost every late event is dropped, but few windows are held in state. Set it to 8 minutes: nothing is lost, but many windows stay open and results are final much later. The platform uses 10 minutes with 1-minute buckets." }));
    reset();
    Sim.loop(body, tick);
  }
});
