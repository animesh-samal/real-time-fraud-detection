/* Champion vs challenger scatter: each payment scored by both; thresholds split the plane into agree / newly blocked / released quadrants. */
Sim.register("shadow", {
  title: "Champion versus challenger, in shadow",
  intro: "Payments stream in and both models score each one. Each dot sits at (champion score, challenger score). Dots in the amber corners are disagreements: the challenger would have decided differently. Only the champion's decision is ever returned to the caller.",
  mount: function (body) {
    var S = Sim.s;
    var svg = Sim.svg(860, 360);
    var stats = Sim.stats([["cmp", "Comparisons"], ["dis", "Disagreement rate"], ["fr", "Fraud rate: champion / challenger"], ["delta", "Score delta p95"]]);
    var diff = 0.35, thrA = 0.6, thrB = 0.6, playing = true, pts = [], rnd = Sim.rng(99), acc = 0;
    function gauss() { return Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd()); }
    function sig(z) { return 1 / (1 + Math.exp(-z)); }
    function make() {
      var fraud = rnd() < 0.06;
      var z = fraud ? 1.6 + gauss() * 1.4 : -3.2 + gauss() * 1.3;
      var zb = z + gauss() * diff * 2.2 + diff * 0.6;
      return { a: sig(z), b: sig(zb), fraud: fraud };
    }
    function reset() { rnd = Sim.rng(99); pts = []; draw(); }
    var P0x = 60, P1x = 380, P0y = 330, P1y = 20;
    function px(v) { return P0x + v * (P1x - P0x); } function py(v) { return P0y - v * (P0y - P1y); }
    function draw() {
      while (svg.firstChild) svg.removeChild(svg.firstChild);
      S("rect", { x: px(thrA), y: py(1), width: px(1) - px(thrA), height: py(thrB) - py(1), fill: "rgba(13,148,136,.10)" }, svg);
      S("rect", { x: px(0), y: py(thrB), width: px(thrA) - px(0), height: py(0) - py(thrB), fill: "rgba(148,163,184,.10)" }, svg);
      S("rect", { x: px(0), y: py(1), width: px(thrA) - px(0), height: py(thrB) - py(1), fill: "rgba(217,119,6,.16)" }, svg);
      S("rect", { x: px(thrA), y: py(thrB), width: px(1) - px(thrA), height: py(0) - py(thrB), fill: "rgba(217,119,6,.16)" }, svg);
      S("rect", { x: P0x, y: P1y, width: P1x - P0x, height: P0y - P1y, fill: "none", stroke: "#cbd5e1" }, svg);
      pts.slice(-900).forEach(function (p) { S("circle", { cx: px(p.a), cy: py(p.b), r: p.fraud ? 3.2 : 2.2, fill: p.fraud ? "#e11d48" : "#64748b", opacity: p.fraud ? 0.9 : 0.45 }, svg); });
      S("line", { x1: px(thrA), x2: px(thrA), y1: P1y, y2: P0y, stroke: "#0d9488", "stroke-width": 2 }, svg);
      S("line", { x1: P0x, x2: P1x, y1: py(thrB), y2: py(thrB), stroke: "#d97706", "stroke-width": 2 }, svg);
      S("text", { x: (P0x + P1x) / 2, y: 352, "text-anchor": "middle", "font-size": 11, fill: "#0f766e", text: "champion score →" }, svg);
      S("text", { x: 30, y: (P0y + P1y) / 2, "text-anchor": "middle", "font-size": 11, fill: "#b45309", transform: "rotate(-90 30 " + (P0y + P1y) / 2 + ")", text: "challenger score →" }, svg);
      S("text", { x: px(thrA / 2), y: py(0.97), "text-anchor": "middle", "font-size": 10, "font-weight": 700, fill: "#b45309", text: "newly blocked" }, svg);
      S("text", { x: px((1 + thrA) / 2), y: py(0.03) - 4, "text-anchor": "middle", "font-size": 10, "font-weight": 700, fill: "#b45309", text: "released" }, svg);
      var n = pts.length, c = { ab: 0, nb: 0, rel: 0, fa: 0, fb: 0 }, deltas = [];
      pts.forEach(function (p) {
        var A = p.a >= thrA, B = p.b >= thrB;
        if (A) c.fa++; if (B) c.fb++;
        if (A && !B) c.rel++; if (!A && B) c.nb++;
        deltas.push(Math.abs(p.a - p.b));
      });
      deltas.sort(function (x, y) { return x - y; });
      var p95 = deltas.length ? deltas[Math.floor(0.95 * (deltas.length - 1))] : 0;
      /* bars */
      var bx = 450;
      S("text", { x: bx, y: 40, "font-size": 13, "font-weight": 700, fill: "#334155", text: "What promotion would change" }, svg);
      var rows = [["Champion flags", c.fa, "#0d9488"], ["Challenger would flag", c.fb, "#d97706"], ["Newly blocked", c.nb, "#e11d48"], ["Released", c.rel, "#64748b"]];
      var mx = Math.max(1, c.fa, c.fb);
      rows.forEach(function (r, i) {
        var y = 64 + i * 46;
        S("text", { x: bx, y: y, "font-size": 12, fill: "#334155", text: r[0] }, svg);
        S("rect", { x: bx, y: y + 6, width: Math.max(2, (r[1] / mx) * 330), height: 18, rx: 5, fill: r[2] }, svg);
        S("text", { x: bx + Math.max(2, (r[1] / mx) * 330) + 8, y: y + 20, "font-size": 12, "font-weight": 700, fill: "#334155", text: r[1] }, svg);
      });
      var verdict = !n ? "" : c.fb > c.fa * 1.4 ? "Challenger is much more aggressive: check the review team's capacity." : c.fb < c.fa * 0.7 ? "Challenger flags far less: check it is not missing fraud." : "Similar alert volume: compare accuracy once labels arrive.";
      S("text", { x: bx, y: 270, "font-size": 12, "font-weight": 700, fill: "#334155", text: verdict }, svg);
      S("text", { x: bx, y: 296, "font-size": 11, fill: "#64748b", text: "red dots are frauds: in production you would not know which yet" }, svg);
      stats.set("cmp", Sim.fmt(n)); stats.set("dis", n ? ((c.nb + c.rel) / n * 100).toFixed(2) + "%" : "-");
      stats.set("fr", n ? (c.fa / n * 100).toFixed(1) + "% / " + (c.fb / n * 100).toFixed(1) + "%" : "-"); stats.set("delta", p95.toFixed(3));
    }
    var playBtn = Sim.button("Pause", function () { playing = !playing; playBtn.textContent = playing ? "Pause" : "Play"; });
    body.appendChild(Sim.h("div", { class: "sim-controls" }, [
      playBtn, Sim.button("Reset", reset),
      Sim.slider("How different is the challenger", 0, 1, 0.05, diff, function (v) { diff = v; reset(); }, function (v) { return v === 0 ? "identical" : v.toFixed(2); }),
      Sim.slider("Champion threshold", 0.05, 0.95, 0.05, thrA, function (v) { thrA = v; draw(); }, function (v) { return v.toFixed(2); }),
      Sim.slider("Challenger threshold", 0.05, 0.95, 0.05, thrB, function (v) { thrB = v; draw(); }, function (v) { return v.toFixed(2); })
    ]));
    body.appendChild(svg);
    body.appendChild(stats);
    body.appendChild(Sim.h("p", { class: "sim-note", text: "Set the difference to 'identical': every dot falls on the diagonal and disagreement is zero, exactly what you see right after a promotion. Then raise the challenger's threshold and watch it 'release' payments the champion blocks." }));
    reset();
    Sim.loop(body, function (dt) { if (!playing || pts.length > 4000) return; acc += dt; if (acc > 0.05) { acc = 0; for (var i = 0; i < 8; i++) pts.push(make()); draw(); } });
  }
});
