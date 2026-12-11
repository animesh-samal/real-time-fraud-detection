/* A topic with keyed partitions and a consumer group: hashing, ordering per key, assignment, rebalancing and lag. */
Sim.register("kafka", {
  title: "Partitions, keys and a consumer group",
  intro: "The producer writes payments keyed by account. hash(key) % partitions picks the partition, so each account's payments stay together and in order. The consumer group shares the partitions; watch lag grow when consumers cannot keep up.",
  mount: function (body) {
    var S = Sim.s;
    var P = 6, C = 2, rate = 6, consumeRate = 4, playing = true;
    var keys = ["C42", "C77", "C1001", "C5", "M17", "C908", "C31", "C2024"];
    var colors = {};
    keys.forEach(function (k, i) { colors[k] = Sim.colors[i % Sim.colors.length]; });
    var parts, groupOffsets, assignment, acc = 0, seq = {}, t = 0;
    var log = Sim.log(); log.style.height = "90px";
    var stats = Sim.stats([["prod", "Produced"], ["cons", "Consumed"], ["lag", "Total lag"], ["idle", "Idle consumers"]]);
    var produced = 0, consumed = 0;
    function hash(s) { var h = 0; for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h; }
    function reset() {
      parts = []; groupOffsets = [];
      for (var p = 0; p < P; p++) { parts.push([]); groupOffsets.push(0); }
      produced = consumed = 0; seq = {};
      rebalance("initial assignment");
    }
    function rebalance(why) {
      assignment = [];
      for (var p = 0; p < P; p++) assignment.push(C ? p % C : -1);
      log.add("rebalance (" + why + "): " + (C ? assignment.map(function (c, p) { return "p" + p + "→c" + (c + 1); }).join("  ") : "no consumers in the group"), "hi");
      draw();
    }
    var svg = Sim.svg(860, 330);
    function draw() {
      while (svg.firstChild) svg.removeChild(svg.firstChild);
      var rowH = Math.min(44, 270 / P);
      S("text", { x: 20, y: 20, "font-size": 12, "font-weight": 700, fill: "#4f46e5", text: "Producer (key = account)" }, svg);
      S("text", { x: 190, y: 20, "font-size": 12, "font-weight": 700, fill: "#0d9488", text: "topic: transactions  (offsets →)" }, svg);
      S("text", { x: 700, y: 20, "font-size": 12, "font-weight": 700, fill: "#0284c7", text: "group: scorer-bridge" }, svg);
      keys.forEach(function (k, i) {
        S("rect", { x: 20, y: 34 + i * 30, width: 70, height: 22, rx: 6, fill: colors[k] }, svg);
        S("text", { x: 55, y: 49 + i * 30, "text-anchor": "middle", "font-size": 11, fill: "#fff", "font-weight": 700, text: k }, svg);
        S("text", { x: 100, y: 49 + i * 30, "font-size": 10, fill: "#64748b", text: "→ p" + (hash(k) % P) }, svg);
      });
      var cellW = 22, x0 = 190, maxCells = 19;
      for (var p = 0; p < P; p++) {
        var y = 32 + p * rowH;
        S("rect", { x: x0, y: y, width: maxCells * cellW + 8, height: rowH - 8, rx: 6, fill: "#f1f5f9" }, svg);
        S("text", { x: x0 - 8, y: y + rowH / 2, "text-anchor": "end", "font-size": 11, fill: "#334155", "font-weight": 700, text: "p" + p }, svg);
        var log_ = parts[p], start = Math.max(0, log_.length - maxCells);
        for (var o = start; o < log_.length; o++) {
          var m = log_[o], cx = x0 + 4 + (o - start) * cellW, read = o < groupOffsets[p];
          S("rect", { x: cx, y: y + 4, width: cellW - 3, height: rowH - 16, rx: 4, fill: colors[m.k], opacity: read ? 0.25 : 1 }, svg);
          S("text", { x: cx + (cellW - 3) / 2, y: y + rowH / 2 + 1, "text-anchor": "middle", "font-size": 9, fill: read ? "#334155" : "#fff", text: m.n }, svg);
        }
        var lag = log_.length - groupOffsets[p];
        S("text", { x: x0 + maxCells * cellW + 14, y: y + rowH / 2, "font-size": 11, fill: lag > 8 ? "#e11d48" : "#64748b", text: "lag " + lag }, svg);
        var c = assignment[p];
        if (c >= 0) {
          S("line", { x1: x0 + maxCells * cellW + 62, y1: y + rowH / 2 - 4, x2: 700, y2: 40 + c * 34, stroke: Sim.colors[(c + 3) % 8], "stroke-width": 1.5, opacity: 0.6 }, svg);
        }
      }
      for (var ci = 0; ci < C; ci++) {
        var has = assignment.indexOf(ci) >= 0;
        S("rect", { x: 700, y: 28 + ci * 34, width: 140, height: 26, rx: 8, fill: has ? Sim.colors[(ci + 3) % 8] : "#e2e8f0" }, svg);
        S("text", { x: 770, y: 45 + ci * 34, "text-anchor": "middle", "font-size": 11, "font-weight": 700, fill: has ? "#fff" : "#64748b", text: "consumer c" + (ci + 1) + (has ? "" : " (idle)") }, svg);
      }
      var totalLag = 0;
      for (var q = 0; q < P; q++) totalLag += parts[q].length - groupOffsets[q];
      stats.set("prod", produced); stats.set("cons", consumed); stats.set("lag", totalLag);
      stats.set("idle", Math.max(0, C - new Set(assignment.filter(function (x) { return x >= 0; })).size));
    }
    var budget = [];
    function tick(dt) {
      if (!playing) return;
      t += dt;
      acc += dt * rate;
      while (acc >= 1) {
        acc -= 1;
        var k = keys[Math.floor(Math.random() * keys.length)];
        seq[k] = (seq[k] || 0) + 1;
        parts[hash(k) % P].push({ k: k, n: seq[k] });
        produced++;
      }
      for (var ci = 0; ci < C; ci++) {
        budget[ci] = (budget[ci] || 0) + dt * consumeRate;
        var mine = [];
        for (var p = 0; p < P; p++) if (assignment[p] === ci) mine.push(p);
        while (budget[ci] >= 1 && mine.length) {
          var best = -1, bestLag = 0;
          mine.forEach(function (p) { var l = parts[p].length - groupOffsets[p]; if (l > bestLag) { bestLag = l; best = p; } });
          if (best < 0) break;
          var m = parts[best][groupOffsets[best]];
          groupOffsets[best]++; consumed++; budget[ci] -= 1;
          if (Math.random() < 0.15) log.add("c" + (ci + 1) + " read p" + best + " offset " + (groupOffsets[best] - 1) + ": " + m.k + " payment #" + m.n, "dim");
        }
        if (budget[ci] > 3) budget[ci] = 3;
      }
      draw();
    }
    var playBtn = Sim.button("Pause", function () { playing = !playing; playBtn.textContent = playing ? "Pause" : "Play"; });
    body.appendChild(Sim.h("div", { class: "sim-controls" }, [
      playBtn,
      Sim.button("Add consumer", function () { if (C < 8) { C++; rebalance("c" + C + " joined"); } }, true),
      Sim.button("Kill a consumer", function () { if (C > 0) { C--; rebalance("c" + (C + 1) + " left"); } }),
      Sim.slider("Partitions", 1, 8, 1, P, function (v) { P = v; reset(); }),
      Sim.slider("Events/s in", 1, 20, 1, rate, function (v) { rate = v; }),
      Sim.slider("Events/s per consumer", 1, 10, 1, consumeRate, function (v) { consumeRate = v; })
    ]));
    body.appendChild(svg);
    body.appendChild(stats);
    body.appendChild(log);
    body.appendChild(Sim.h("p", { class: "sim-note", text: "Each account's payments are numbered #1, #2, #3... in production order. Within a partition they are always read in that order. Kill every consumer and the log simply waits: nothing is lost." }));
    reset();
    Sim.loop(body, tick);
  }
});
