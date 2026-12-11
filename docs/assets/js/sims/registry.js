/* Model registry: train new versions, move aliases (promote, roll back), and watch two serving replicas pick up the change on their next poll. */
Sim.register("registry", {
  title: "Model registry, aliases and hot reload",
  intro: "The registry holds numbered versions of fraud-lgbm. Aliases point at versions. Two scoring replicas poll the registry every 15 seconds (sped up here) and swap models when an alias moves. Train, promote and roll back, and watch traffic never stop.",
  mount: function (body) {
    var S = Sim.s, POLL = 15;
    var svg = Sim.svg(860, 330);
    var log = Sim.log();
    var versions, aliases, reps, clock, playing = true, served;
    function reset() {
      versions = [{ v: 1, prof: "baseline", prec: 0.74, thr: 0.58 }, { v: 2, prof: "deep", prec: 0.77, thr: 0.61 }];
      aliases = { champion: 1, challenger: 2 };
      reps = [{ name: "scoring-a", next: 4, ch: 1, cl: 2, loading: 0 }, { name: "scoring-b", next: 11, ch: 1, cl: 2, loading: 0 }];
      clock = 0; served = 0; log.clear(); log.add("registry: fraud-lgbm v1 @champion, v2 @challenger");
      draw();
    }
    function train() {
      var n = versions.length + 1, prof = n % 2 ? "baseline" : "deep";
      var prec = Math.round((0.72 + Math.random() * 0.08) * 1000) / 1000;
      versions.push({ v: n, prof: prof, prec: prec, thr: Math.round((0.5 + Math.random() * 0.2) * 100) / 100 });
      aliases.challenger = n;
      log.add("train.py --register --alias challenger  →  v" + n + " (precision@80% " + prec.toFixed(3) + ")");
      draw();
    }
    function promote() {
      if (aliases.champion === aliases.challenger) { log.add("promote.py: challenger is already champion; train a new one first", "muted"); return; }
      aliases["previous-champion"] = aliases.champion;
      log.add("promote.py  →  champion: v" + aliases.champion + " -> v" + aliases.challenger);
      aliases.champion = aliases.challenger;
      draw();
    }
    function rollback() {
      if (!aliases["previous-champion"]) { log.add("no previous-champion alias yet", "muted"); return; }
      log.add("rollback  →  champion: v" + aliases.champion + " -> v" + aliases["previous-champion"]);
      aliases.champion = aliases["previous-champion"];
      draw();
    }
    function tick(dt) {
      if (!playing) return;
      clock += dt * 3; served += dt * 3 * 500;
      reps.forEach(function (r) {
        if (r.loading > 0) {
          r.loading -= dt * 3;
          if (r.loading <= 0) { r.ch = r.pendCh; r.cl = r.pendCl; log.add(r.name + ": loaded champion v" + r.ch + ", challenger v" + r.cl); }
        } else if (clock >= r.next) {
          r.next = clock + POLL;
          if (r.ch !== aliases.champion || r.cl !== aliases.challenger) { r.loading = 2; r.pendCh = aliases.champion; r.pendCl = aliases.challenger; log.add(r.name + ": alias moved, downloading models:/fraud-lgbm/" + aliases.champion); }
        }
      });
      draw();
    }
    function draw() {
      while (svg.firstChild) svg.removeChild(svg.firstChild);
      S("text", { x: 20, y: 22, "font-size": 13, "font-weight": 700, fill: "#334155", text: "MLflow registry: fraud-lgbm" }, svg);
      var show = versions.slice(-6);
      show.forEach(function (ver, i) {
        var y = 36 + i * 46;
        S("rect", { x: 20, y: y, width: 300, height: 38, rx: 10, fill: "#f5f3ff", stroke: "#c4b5fd" }, svg);
        S("text", { x: 34, y: y + 24, "font-size": 14, "font-weight": 800, fill: "#5b21b6", text: "v" + ver.v }, svg);
        S("text", { x: 72, y: y + 16, "font-size": 11, fill: "#4c1d95", text: ver.prof }, svg);
        S("text", { x: 72, y: y + 30, "font-size": 10, fill: "#6d28d9", text: "precision " + ver.prec.toFixed(3) + " · threshold " + ver.thr }, svg);
        var ax = 314;
        Object.keys(aliases).forEach(function (a) {
          if (aliases[a] !== ver.v) return;
          var col = a === "champion" ? "#0d9488" : a === "challenger" ? "#d97706" : "#64748b";
          var lab = a === "previous-champion" ? "prev" : a;
          var w = lab.length * 6.6 + 12;
          S("rect", { x: ax - w, y: y + 9, width: w, height: 20, rx: 10, fill: col }, svg);
          S("text", { x: ax - w / 2, y: y + 23, "text-anchor": "middle", "font-size": 10, "font-weight": 700, fill: "#fff", text: lab }, svg);
          ax -= w + 4;
        });
      });
      /* replicas */
      reps.forEach(function (r, i) {
        var x = 420 + i * 220, y = 50;
        S("rect", { x: x, y: y, width: 200, height: 170, rx: 14, fill: "#fff1f2", stroke: "#fda4af" }, svg);
        S("text", { x: x + 100, y: y + 24, "text-anchor": "middle", "font-size": 13, "font-weight": 800, fill: "#9f1239", text: r.name }, svg);
        S("rect", { x: x + 16, y: y + 40, width: 168, height: 40, rx: 10, fill: "#0d9488" }, svg);
        S("text", { x: x + 100, y: y + 65, "text-anchor": "middle", "font-size": 13, "font-weight": 700, fill: "#fff", text: "champion v" + r.ch }, svg);
        S("rect", { x: x + 16, y: y + 88, width: 168, height: 32, rx: 10, fill: "#fef3c7", stroke: "#d97706" }, svg);
        S("text", { x: x + 100, y: y + 109, "text-anchor": "middle", "font-size": 12, "font-weight": 700, fill: "#92400e", text: "challenger v" + r.cl + " (shadow)" }, svg);
        var t = r.loading > 0 ? "loading new model..." : "next poll in " + Math.max(0, r.next - clock).toFixed(0) + " s";
        S("text", { x: x + 100, y: y + 146, "text-anchor": "middle", "font-size": 11, fill: r.loading > 0 ? "#e11d48" : "#64748b", text: t }, svg);
        var stale = r.ch !== aliases.champion;
        if (stale) S("text", { x: x + 100, y: y + 162, "text-anchor": "middle", "font-size": 10, "font-weight": 700, fill: "#d97706", text: "registry has moved on" }, svg);
        S("line", { x1: 322, y1: 60, x2: x, y2: y + 60, stroke: "#cbd5e1", "stroke-dasharray": "4 4" }, svg);
      });
      S("text", { x: 640, y: 254, "text-anchor": "middle", "font-size": 13, fill: "#334155", text: "requests served without interruption: " + Sim.fmt(served) }, svg);
      for (var k = 0; k < 14; k++) {
        var px = 430 + ((clock * 90 + k * 30) % 420);
        S("circle", { cx: px, cy: 280, r: 4, fill: "#4f46e5", opacity: 0.7 }, svg);
      }
      S("text", { x: 640, y: 310, "text-anchor": "middle", "font-size": 11, fill: "#64748b", text: "simulated clock " + clock.toFixed(0) + " s (3× speed)" }, svg);
    }
    var playBtn = Sim.button("Pause", function () { playing = !playing; playBtn.textContent = playing ? "Pause" : "Play"; });
    body.appendChild(Sim.h("div", { class: "sim-controls" }, [
      Sim.button("Train new challenger", train, true),
      Sim.button("Promote challenger", promote),
      Sim.button("Roll back", rollback),
      playBtn, Sim.button("Reset", reset)
    ]));
    body.appendChild(svg);
    body.appendChild(log);
    body.appendChild(Sim.h("p", { class: "sim-note", text: "Notice that the two replicas switch at different moments: for a few seconds they can serve different champions. That is normal with polling, and harmless here. Rollback is just another alias move." }));
    reset();
    Sim.loop(body, tick);
  }
});
