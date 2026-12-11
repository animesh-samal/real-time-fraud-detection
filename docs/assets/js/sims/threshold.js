/* Score distributions for legitimate and fraudulent payments, a draggable threshold, the confusion matrix and the PR curve. */
Sim.register("threshold", {
  title: "Threshold, confusion matrix and the PR curve",
  intro: "400 legitimate payments (grey) and 40 frauds (red), placed by the score a model gave them. Everything right of the threshold is flagged. Real data is far more imbalanced (1:668); here the frauds are over-represented so you can see them.",
  mount: function (body) {
    var S = Sim.s, NL = 400, NF = 40;
    var svg = Sim.svg(860, 330);
    var stats = Sim.stats([["prec", "Precision"], ["rec", "Recall"], ["fpr", "False positive rate"], ["acc", "Accuracy"]]);
    var thr = 0.5, quality = 2.2, pts, curve;
    function gauss(r) { return Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r()); }
    function sig(z) { return 1 / (1 + Math.exp(-z)); }
    function gen() {
      var r = Sim.rng(12345);
      pts = [];
      for (var i = 0; i < NL; i++) pts.push({ y: 0, s: sig(-quality + gauss(r) * 1.1), j: r() });
      for (var k = 0; k < NF; k++) pts.push({ y: 1, s: sig(quality * 0.6 + gauss(r) * 1.3), j: r() });
      var sorted = pts.slice().sort(function (a, b) { return b.s - a.s; });
      curve = []; var tp = 0, fp = 0;
      sorted.forEach(function (p) { if (p.y) tp++; else fp++; curve.push([tp / NF, tp / (tp + fp)]); });
      var ap = 0, prevR = 0;
      curve.forEach(function (c) { ap += (c[0] - prevR) * c[1]; prevR = c[0]; });
      gen.ap = ap;
      draw();
    }
    function counts() {
      var c = { tp: 0, fp: 0, fn: 0, tn: 0 };
      pts.forEach(function (p) { var f = p.s >= thr; if (p.y && f) c.tp++; else if (!p.y && f) c.fp++; else if (p.y) c.fn++; else c.tn++; });
      return c;
    }
    var x0 = 30, x1 = 500, sx = function (s) { return x0 + s * (x1 - x0); };
    function draw() {
      while (svg.firstChild) svg.removeChild(svg.firstChild);
      S("rect", { x: sx(thr), y: 30, width: x1 - sx(thr), height: 200, fill: "rgba(225,29,72,.06)" }, svg);
      S("text", { x: x0, y: 20, "font-size": 13, "font-weight": 700, fill: "#334155", text: "Payments by model score" }, svg);
      pts.forEach(function (p) {
        var y = p.y ? 50 + p.j * 60 : 130 + p.j * 90;
        S("circle", { cx: sx(p.s), cy: y, r: p.y ? 4.5 : 3, fill: p.y ? "#e11d48" : "#94a3b8", opacity: p.y ? 0.95 : 0.6 }, svg);
      });
      S("text", { x: x0, y: 46, "font-size": 10, fill: "#e11d48", text: "fraud" }, svg);
      S("text", { x: x0, y: 126, "font-size": 10, fill: "#64748b", text: "legitimate" }, svg);
      S("line", { x1: sx(thr), x2: sx(thr), y1: 28, y2: 236, stroke: "#4f46e5", "stroke-width": 3 }, svg);
      S("text", { x: sx(thr) + 5, y: 40, "font-size": 11, "font-weight": 700, fill: "#4f46e5", text: "threshold " + thr.toFixed(2) + "  →  flagged" }, svg);
      for (var t = 0; t <= 10; t += 2) S("text", { x: sx(t / 10), y: 250, "text-anchor": "middle", "font-size": 10, fill: "#64748b", text: (t / 10).toFixed(1) }, svg);
      /* confusion matrix */
      var c = counts(), mx = 60, my = 266, cw = 110, ch = 26;
      var cells = [["TP " + c.tp, "#e11d48", "#fff"], ["FP " + c.fp, "#fde68a", "#78350f"], ["FN " + c.fn, "#fecdd3", "#9f1239"], ["TN " + c.tn, "#e2e8f0", "#334155"]];
      S("text", { x: mx + cw, y: my - 4, "text-anchor": "middle", "font-size": 10, fill: "#64748b", text: "actually fraud" }, svg);
      S("text", { x: mx + cw * 2 + 4, y: my - 4, "text-anchor": "middle", "font-size": 10, fill: "#64748b", text: "actually legit" }, svg);
      cells.forEach(function (cell, i) {
        var cx = mx + 55 + (i % 2) * (cw + 4), cy = my + Math.floor(i / 2) * (ch + 4);
        S("rect", { x: cx, y: cy, width: cw, height: ch, rx: 6, fill: cell[1] }, svg);
        S("text", { x: cx + cw / 2, y: cy + 17, "text-anchor": "middle", "font-size": 12, "font-weight": 700, fill: cell[2], text: cell[0] }, svg);
      });
      S("text", { x: mx + 50, y: my + 17, "text-anchor": "end", "font-size": 10, fill: "#64748b", text: "flagged" }, svg);
      S("text", { x: mx + 50, y: my + 47, "text-anchor": "end", "font-size": 10, fill: "#64748b", text: "not flagged" }, svg);
      /* PR curve */
      var px0 = 580, px1 = 840, py0 = 230, py1 = 30;
      S("text", { x: px0, y: 20, "font-size": 13, "font-weight": 700, fill: "#334155", text: "Precision-recall curve" }, svg);
      S("rect", { x: px0, y: py1, width: px1 - px0, height: py0 - py1, fill: "#f8fafc", stroke: "#e2e8f0" }, svg);
      var d = curve.map(function (p, i) { return (i ? "L" : "M") + (px0 + p[0] * (px1 - px0)).toFixed(1) + " " + (py0 - p[1] * (py0 - py1)).toFixed(1); }).join(" ");
      S("path", { d: d, fill: "none", stroke: "#0d9488", "stroke-width": 2.5 }, svg);
      var rec = c.tp / NF, prec = c.tp + c.fp ? c.tp / (c.tp + c.fp) : 1;
      S("line", { x1: px0 + 0.8 * (px1 - px0), x2: px0 + 0.8 * (px1 - px0), y1: py1, y2: py0, stroke: "#d97706", "stroke-dasharray": "4 3" }, svg);
      S("text", { x: px0 + 0.8 * (px1 - px0) - 4, y: py1 + 14, "text-anchor": "end", "font-size": 10, fill: "#d97706", text: "80% recall" }, svg);
      S("circle", { cx: px0 + rec * (px1 - px0), cy: py0 - prec * (py0 - py1), r: 7, fill: "#4f46e5", stroke: "#fff", "stroke-width": 2 }, svg);
      S("text", { x: (px0 + px1) / 2, y: 250, "text-anchor": "middle", "font-size": 10, fill: "#64748b", text: "recall →" }, svg);
      S("text", { x: px0 - 8, y: 130, "text-anchor": "middle", "font-size": 10, fill: "#64748b", transform: "rotate(-90 " + (px0 - 8) + " 130)", text: "precision →" }, svg);
      S("text", { x: 710, y: 290, "text-anchor": "middle", "font-size": 12, fill: "#334155", text: "PR-AUC (average precision): " + gen.ap.toFixed(2) }, svg);
      S("text", { x: 710, y: 310, "text-anchor": "middle", "font-size": 11, fill: "#64748b", text: "a random model would score " + (NF / (NF + NL)).toFixed(2) }, svg);
      stats.set("prec", (prec * 100).toFixed(1) + "%"); stats.set("rec", (rec * 100).toFixed(1) + "%");
      stats.set("fpr", (c.fp / NL * 100).toFixed(1) + "%"); stats.set("acc", ((c.tp + c.tn) / (NF + NL) * 100).toFixed(1) + "%");
    }
    var thrSlider = Sim.slider("Threshold", 0.01, 0.99, 0.01, thr, function (v) { thr = v; draw(); }, function (v) { return v.toFixed(2); });
    body.appendChild(Sim.h("div", { class: "sim-controls" }, [
      thrSlider,
      Sim.slider("Model quality", 0.6, 4, 0.2, quality, function (v) { quality = v; gen(); }, function (v) { return v < 1.4 ? "weak" : v < 2.8 ? "decent" : "strong"; }),
      Sim.button("Find 80% recall", function () {
        var fr = pts.filter(function (p) { return p.y; }).map(function (p) { return p.s; }).sort(function (a, b) { return b - a; });
        thr = Math.floor(fr[Math.ceil(0.8 * NF) - 1] * 100) / 100;
        thrSlider.input.value = thr; thrSlider.querySelector("b").textContent = thr.toFixed(2); draw();
      }, true)
    ]));
    body.appendChild(svg);
    body.appendChild(stats);
    body.appendChild(Sim.h("p", { class: "sim-note", text: "Slide the threshold to 0.99: precision is high, recall tiny. Slide it to 0.05: recall near 100%, precision collapses. Accuracy barely moves the whole time, which is why it is useless here. Then weaken the model and watch the curve sag towards the random baseline." }));
    gen();
  }
});
