/* One sender's timeline with a fraud burst. Click an event to see which payments its 1-hour count includes under a leaky definition versus the point-in-time rule. */
Sim.register("leakage", {
  title: "Leaky features versus the point-in-time rule",
  intro: "One sender's payments over 90 minutes, with 1-minute buckets drawn as ticks. The red ones are a fraud burst after an account takeover. Click any payment to see which payments its orig_cnt_1h feature counts. Switch definitions to see how a leaky feature 'knows' the future.",
  mount: function (body) {
    var S = Sim.s;
    var svg = Sim.svg(860, 280);
    var stats = Sim.stats([["sel", "Selected payment at"], ["val", "Its orig_cnt_1h"], ["first", "First fraud's count"], ["auc", "Offline → production PR-AUC"]]);
    var mode = "pit", sel;
    var ev = [3.4, 11.2, 19.8, 26.5, 34.1, 41.7, 49.3, 57.6, 66.2, 70.2, 71.6, 73.1, 74.5, 76.2, 84.8].map(function (t, i) { return { t: t, fraud: i >= 9 && i <= 13 }; });
    sel = 9;
    var x0 = 30, x1 = 830, T = 90, sx = function (t) { return x0 + (t / T) * (x1 - x0); };
    function counted(i) {
      var t = ev[i].t;
      return ev.map(function (e, j) {
        if (mode === "leaky") return Math.abs(e.t - t) <= 30; /* the hour centred on the payment, itself included */
        if (mode === "incl") return e.t > t - 60 && e.t <= t; /* up to and including itself */
        var hi = Math.floor(t) - 1, lo = Math.ceil(t - 60), b = Math.floor(e.t); /* point-in-time */
        return b >= lo && b <= hi;
      });
    }
    function draw() {
      while (svg.firstChild) svg.removeChild(svg.firstChild);
      var t = ev[sel].t, c = counted(sel);
      var a, b;
      if (mode === "leaky") { a = t - 30; b = t + 30; }
      else if (mode === "incl") { a = t - 60; b = t; }
      else { a = Math.ceil(t - 60); b = Math.floor(t); }
      a = Math.max(0, a); b = Math.min(T, b);
      S("rect", { x: sx(a), y: 50, width: sx(b) - sx(a), height: 120, rx: 8, fill: mode === "pit" ? "rgba(13,148,136,.10)" : "rgba(225,29,72,.10)", stroke: mode === "pit" ? "#0d9488" : "#e11d48", "stroke-dasharray": "5 4" }, svg);
      S("text", { x: (sx(a) + sx(b)) / 2, y: 44, "text-anchor": "middle", "font-size": 12, "font-weight": 700, fill: mode === "pit" ? "#0f766e" : "#be123c", text: { pit: "closed buckets that started inside the hour", leaky: "the hour around the payment (sees the future)", incl: "the hour up to and including the payment" }[mode] }, svg);
      for (var m = 0; m <= T; m++) S("line", { x1: sx(m), x2: sx(m), y1: 166, y2: m % 10 === 0 ? 178 : 171, stroke: "#cbd5e1" }, svg);
      for (var k = 0; k <= T; k += 10) S("text", { x: sx(k), y: 194, "text-anchor": "middle", "font-size": 10, fill: "#64748b", text: k + " min" }, svg);
      S("line", { x1: x0, x2: x1, y1: 166, y2: 166, stroke: "#94a3b8" }, svg);
      if (mode === "pit") {
        S("rect", { x: sx(Math.floor(t)), y: 60, width: sx(1) - sx(0), height: 106, fill: "rgba(217,119,6,.18)" }, svg);
      }
      ev.forEach(function (e, j) {
        var y = e.fraud ? 96 : 120;
        var g = S("g", { style: "cursor:pointer" }, svg);
        g.addEventListener("click", function () { sel = j; draw(); });
        S("circle", { cx: sx(e.t), cy: y, r: j === sel ? 10 : 7, fill: e.fraud ? "#e11d48" : "#64748b", stroke: c[j] ? "#0f172a" : "#fff", "stroke-width": c[j] ? 3 : 2 }, g);
        S("circle", { cx: sx(e.t), cy: y, r: 14, fill: "transparent" }, g);
      });
      S("line", { x1: sx(t), x2: sx(t), y1: 56, y2: 166, stroke: "#4f46e5", "stroke-width": 2 }, svg);
      S("text", { x: sx(t) + 6, y: 70, "font-size": 11, "font-weight": 700, fill: "#4f46e5", text: "prediction time" }, svg);
      S("text", { x: 430, y: 222, "text-anchor": "middle", "font-size": 12, fill: "#334155", text: "dark ring = counted in the feature  ·  amber column = the still-open bucket, ignored by the point-in-time rule" }, svg);
      var verdict = { pit: "The first fraud sees only normal history: the model must learn real signals.", leaky: "The first fraud already counts the four frauds after it: impossible in production.", incl: "Each payment counts itself; the live system never has that in Redis in time." }[mode];
      S("text", { x: 430, y: 252, "text-anchor": "middle", "font-size": 13, "font-weight": 700, fill: mode === "pit" ? "#0f766e" : "#be123c", text: verdict }, svg);
      var n = c.filter(Boolean).length, first = counted(9).filter(Boolean).length;
      stats.set("sel", t.toFixed(1) + " min"); stats.set("val", n); stats.set("first", first);
      stats.set("auc", { pit: "0.87 → 0.86", leaky: "0.97 → 0.55", incl: "0.93 → 0.74" }[mode]);
    }
    body.appendChild(Sim.h("div", { class: "sim-controls" }, [
      Sim.select("Feature definition", [["pit", "point-in-time (ours)"], ["incl", "includes the payment itself"], ["leaky", "centred window (future leak)"]], mode, function (v) { mode = v; draw(); }),
      Sim.button("Select first fraud", function () { sel = 9; draw(); }, true),
      Sim.button("Select last fraud", function () { sel = 13; draw(); })
    ]));
    body.appendChild(svg);
    body.appendChild(stats);
    body.appendChild(Sim.h("p", { class: "sim-note", text: "The PR-AUC pairs are illustrative, not measured: they show the typical shape of the problem. Leaky features give a spectacular offline score that collapses in production; the point-in-time rule gives an honest score that holds up." }));
    draw();
  }
});
