/* Gradient boosting with stumps on a 1-D regression problem: each round fits a stump to the residuals and adds it, scaled by the learning rate. */
Sim.register("boosting", {
  title: "Gradient boosting, one tree at a time",
  intro: "The dots are training examples; the teal line is the model's current prediction. Each round fits one tiny tree (a single split) to the residuals, the grey bars, and adds it scaled by the learning rate. Watch the residuals shrink.",
  mount: function (body) {
    var S = Sim.s, N = 60;
    var svg = Sim.svg(860, 320);
    var stats = Sim.stats([["round", "Trees so far"], ["mse", "Training error (MSE)"], ["split", "Last split at x ="], ["val", "Validation error"]]);
    var lr = 0.3, xs, ys, vx, vy, pred, vpred, trees, playing = false, acc = 0, lastSplit = null;
    function f(x) { return Math.sin(x * 1.3) * 1.4 + (x > 3.2 ? 1.2 : 0) + 0.15 * x; }
    function reset() {
      var r = Sim.rng(7);
      xs = []; ys = []; vx = []; vy = [];
      for (var i = 0; i < N; i++) { var x = (i + r()) / N * 6; xs.push(x); ys.push(f(x) + (r() - 0.5) * 0.9); }
      for (var k = 0; k < 40; k++) { var x2 = r() * 6; vx.push(x2); vy.push(f(x2) + (r() - 0.5) * 0.9); }
      var mean = ys.reduce(function (a, b) { return a + b; }, 0) / N;
      pred = xs.map(function () { return mean; }); vpred = vx.map(function () { return mean; });
      trees = [{ c: mean }]; lastSplit = null;
      draw();
    }
    function mse(a, b) { var s = 0; for (var i = 0; i < a.length; i++) s += (a[i] - b[i]) * (a[i] - b[i]); return s / a.length; }
    function step() {
      var res = ys.map(function (y, i) { return y - pred[i]; });
      var idx = xs.map(function (x, i) { return i; }).sort(function (a, b) { return xs[a] - xs[b]; });
      var best = null, total = res.reduce(function (a, b) { return a + b; }, 0), left = 0;
      for (var j = 0; j < idx.length - 1; j++) {
        left += res[idx[j]];
        var nl = j + 1, nr = N - nl, right = total - left;
        var gain = left * left / nl + right * right / nr;
        if (!best || gain > best.gain) best = { gain: gain, t: (xs[idx[j]] + xs[idx[j + 1]]) / 2, l: left / nl, r: right / nr };
      }
      trees.push(best); lastSplit = best;
      pred = pred.map(function (p, i) { return p + lr * (xs[i] < best.t ? best.l : best.r); });
      vpred = vpred.map(function (p, i) { return p + lr * (vx[i] < best.t ? best.l : best.r); });
      draw();
    }
    function model(x) { var s = trees[0].c; for (var i = 1; i < trees.length; i++) s += lr * (x < trees[i].t ? trees[i].l : trees[i].r); return s; }
    var X0 = 50, X1 = 830, Y0 = 280, Y1 = 30, sx = function (x) { return X0 + x / 6 * (X1 - X0); }, sy = function (y) { return Y0 - (y + 2.5) / 6 * (Y0 - Y1); };
    function draw() {
      while (svg.firstChild) svg.removeChild(svg.firstChild);
      S("rect", { x: X0, y: Y1, width: X1 - X0, height: Y0 - Y1, fill: "#f8fafc", stroke: "#e2e8f0" }, svg);
      xs.forEach(function (x, i) {
        S("line", { x1: sx(x), x2: sx(x), y1: sy(ys[i]), y2: sy(pred[i]), stroke: "#94a3b8", "stroke-width": 3, opacity: 0.55 }, svg);
      });
      xs.forEach(function (x, i) { S("circle", { cx: sx(x), cy: sy(ys[i]), r: 4, fill: "#d97706" }, svg); });
      var d = "";
      for (var k = 0; k <= 300; k++) { var x = k / 300 * 6; d += (k ? "L" : "M") + sx(x).toFixed(1) + " " + sy(model(x)).toFixed(1); }
      S("path", { d: d, fill: "none", stroke: "#0d9488", "stroke-width": 3 }, svg);
      if (lastSplit) {
        S("line", { x1: sx(lastSplit.t), x2: sx(lastSplit.t), y1: Y1, y2: Y0, stroke: "#4f46e5", "stroke-dasharray": "5 4", "stroke-width": 2 }, svg);
        S("text", { x: sx(lastSplit.t) + 5, y: Y1 + 16, "font-size": 11, "font-weight": 700, fill: "#4f46e5", text: "last tree: x < " + lastSplit.t.toFixed(2) + " ?" }, svg);
      }
      S("text", { x: 440, y: 306, "text-anchor": "middle", "font-size": 12, fill: "#334155", text: "amber = training examples · teal = sum of all trees so far · grey = residuals the next tree will fit" }, svg);
      stats.set("round", trees.length - 1); stats.set("mse", mse(ys, pred).toFixed(3));
      stats.set("split", lastSplit ? lastSplit.t.toFixed(2) : "-"); stats.set("val", mse(vy, vpred).toFixed(3));
    }
    var playBtn = Sim.button("Auto-play", function () { playing = !playing; playBtn.textContent = playing ? "Pause" : "Auto-play"; });
    body.appendChild(Sim.h("div", { class: "sim-controls" }, [
      Sim.button("Add one tree", step, true),
      Sim.button("Add 10 trees", function () { for (var i = 0; i < 10; i++) step(); }),
      playBtn, Sim.button("Reset", reset),
      Sim.slider("Learning rate", 0.05, 1, 0.05, lr, function (v) { lr = v; reset(); }, function (v) { return v.toFixed(2); })
    ]));
    body.appendChild(svg);
    body.appendChild(stats);
    body.appendChild(Sim.h("p", { class: "sim-note", text: "Add trees until the training error stops falling, then keep going: training error keeps shrinking while validation error flattens or creeps up. That turning point is what early stopping finds. With learning rate 1.0 the model jumps around; with 0.05 it needs many more trees but moves smoothly." }));
    reset(); step(); step(); step();
    Sim.loop(body, function (dt) { if (!playing) return; acc += dt; if (acc > 0.35) { acc = 0; if (trees.length < 400) step(); } });
  }
});
