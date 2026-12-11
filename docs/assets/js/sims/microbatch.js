/* Micro-batches: events accumulate between triggers, each batch updates a state table, and the output mode decides what is written to the sink. */
Sim.register("microbatch", {
  title: "Micro-batches, state and output modes",
  intro: "Payments arrive from Kafka continuously. Every trigger, Spark takes the new ones as a micro-batch, adds them into its state table (count and total per account and bucket), and writes rows to Redis. Switch the output mode to see what each batch writes.",
  mount: function (body) {
    var S = Sim.s;
    var accounts = ["C101", "C202", "C303", "C404"];
    var svg = Sim.svg(860, 330);
    var stats = Sim.stats([["batch", "Micro-batch number"], ["rows", "Rows written by last batch"], ["total", "Rows written in total"], ["offset", "Committed Kafka offset"]]);
    var mode = "update", trigger = 3, rate = 2.2, playing = true;
    var clock, sinceTrigger, buffer, state, offset, batchNo, written, lastOut, nextArrival, rnd, bucket, flash;
    function reset() {
      rnd = Sim.rng(Math.floor(Math.random() * 1e6));
      clock = 0; sinceTrigger = 0; buffer = []; state = {}; offset = 0; batchNo = 0; written = 0; lastOut = []; nextArrival = 0.3; bucket = 0; flash = 0;
      draw();
    }
    function keyOf(a, b) { return a + "|" + b; }
    function runBatch() {
      batchNo++;
      var changed = {};
      buffer.forEach(function (ev) {
        var k = keyOf(ev.acct, ev.bucket);
        if (!state[k]) state[k] = { acct: ev.acct, bucket: ev.bucket, cnt: 0, total: 0 };
        state[k].cnt++; state[k].total += ev.amt;
        changed[k] = true;
        offset = ev.off + 1;
      });
      var keys = Object.keys(state);
      var wmBucket = bucket - 1; /* buckets older than the previous one are past the watermark */
      if (mode === "complete") lastOut = keys.slice();
      else if (mode === "update") lastOut = Object.keys(changed);
      else lastOut = keys.filter(function (k) { return state[k].bucket < wmBucket && !state[k].emitted; });
      lastOut.forEach(function (k) { if (mode === "append") state[k].emitted = true; });
      /* state cleanup: buckets far behind the watermark are dropped (append keeps them until emitted) */
      keys.forEach(function (k) {
        var st = state[k];
        if (st.bucket < wmBucket - 1 && (mode !== "append" || st.emitted)) delete state[k];
      });
      if (mode === "complete") lastOut = lastOut.filter(function (k) { return state[k]; });
      written += lastOut.length;
      buffer = [];
      flash = 1;
    }
    function draw() {
      while (svg.firstChild) svg.removeChild(svg.firstChild);
      /* Kafka log */
      S("text", { x: 20, y: 22, "font-size": 13, "font-weight": 700, fill: "#334155", text: "Kafka: new events since last batch" }, svg);
      S("rect", { x: 20, y: 32, width: 250, height: 250, rx: 12, fill: "#f8fafc", stroke: "#cbd5e1" }, svg);
      buffer.slice(-14).forEach(function (ev, i) {
        var y = 52 + i * 16.5;
        S("rect", { x: 30, y: y - 11, width: 230, height: 14, rx: 4, fill: "#ede9fe" }, svg);
        [["#" + ev.off, 36], [ev.acct, 84], ["₹" + Sim.fmt(ev.amt), 134], ["b" + ev.bucket, 222]].forEach(function (c) {
          S("text", { x: c[1], y: y, "font-size": 11, fill: "#4c1d95", "font-family": "JetBrains Mono, monospace", text: c[0] }, svg);
        });
      });
      if (buffer.length > 14) S("text", { x: 145, y: 276, "text-anchor": "middle", "font-size": 11, fill: "#64748b", text: "+ " + (buffer.length - 14) + " more" }, svg);
      /* trigger clock */
      var frac = Math.min(1, sinceTrigger / trigger);
      S("text", { x: 345, y: 22, "text-anchor": "middle", "font-size": 13, "font-weight": 700, fill: "#334155", text: "Trigger" }, svg);
      S("circle", { cx: 345, cy: 90, r: 40, fill: "#fff", stroke: "#e2e8f0", "stroke-width": 8 }, svg);
      var ang = frac * 2 * Math.PI - Math.PI / 2, large = frac > 0.5 ? 1 : 0;
      if (frac > 0.001) S("path", { d: "M345 50 A40 40 0 " + large + " 1 " + (345 + 40 * Math.cos(ang)).toFixed(2) + " " + (90 + 40 * Math.sin(ang)).toFixed(2), fill: "none", stroke: "#0284c7", "stroke-width": 8, "stroke-linecap": "round" }, svg);
      S("text", { x: 345, y: 95, "text-anchor": "middle", "font-size": 14, "font-weight": 700, fill: "#0284c7", text: (trigger - sinceTrigger).toFixed(1) + " s" }, svg);
      S("text", { x: 345, y: 152, "text-anchor": "middle", "font-size": 11, fill: "#64748b", text: "every " + trigger + " s" }, svg);
      S("text", { x: 345, y: 190, "text-anchor": "middle", "font-size": 12, fill: "#334155", text: "current bucket" }, svg);
      S("text", { x: 345, y: 214, "text-anchor": "middle", "font-size": 22, "font-weight": 800, fill: "#d97706", text: "b" + bucket }, svg);
      S("text", { x: 345, y: 244, "text-anchor": "middle", "font-size": 11, fill: "#64748b", text: "watermark: b" + Math.max(0, bucket - 1) }, svg);
      /* arrows */
      S("path", { d: "M275 160 L300 160", stroke: "#94a3b8", "stroke-width": 2, "marker-end": "" }, svg);
      S("path", { d: "M390 160 L415 160", stroke: "#94a3b8", "stroke-width": 2 }, svg);
      /* state table */
      S("text", { x: 420, y: 22, "font-size": 13, "font-weight": 700, fill: "#334155", text: "State table (RocksDB)" }, svg);
      S("rect", { x: 420, y: 32, width: 230, height: 250, rx: 12, fill: "#f0f9ff", stroke: "#bae6fd" }, svg);
      [["account", 432], ["bucket", 492], ["cnt", 548], ["total", 584]].forEach(function (c) {
        S("text", { x: c[1], y: 52, "font-size": 11, "font-weight": 700, fill: "#075985", text: c[0] }, svg);
      });
      var keys = Object.keys(state).sort();
      var outSet = {}; lastOut.forEach(function (k) { outSet[k] = true; });
      keys.slice(0, 12).forEach(function (k, i) {
        var st = state[k], y = 72 + i * 17;
        if (outSet[k]) S("rect", { x: 426, y: y - 12, width: 218, height: 16, rx: 4, fill: "rgba(13,148,136," + (0.15 + 0.35 * flash) + ")" }, svg);
        [[st.acct, 432], ["b" + st.bucket, 492], [String(st.cnt), 548], [Sim.fmt(st.total), 584]].forEach(function (c) {
          S("text", { x: c[1], y: y, "font-size": 11, fill: "#0f172a", "font-family": "JetBrains Mono, monospace", text: c[0] }, svg);
        });
      });
      if (keys.length > 12) S("text", { x: 535, y: 276, "text-anchor": "middle", "font-size": 11, fill: "#64748b", text: "+ " + (keys.length - 12) + " more rows" }, svg);
      S("path", { d: "M655 160 L680 160", stroke: "#94a3b8", "stroke-width": 2 }, svg);
      /* sink */
      S("text", { x: 685, y: 22, "font-size": 13, "font-weight": 700, fill: "#334155", text: "Written to Redis" }, svg);
      S("rect", { x: 685, y: 32, width: 160, height: 250, rx: 12, fill: "#f0fdfa", stroke: "#99f6e4" }, svg);
      S("text", { x: 765, y: 56, "text-anchor": "middle", "font-size": 34, "font-weight": 800, fill: "#0d9488", text: String(lastOut.length) }, svg);
      S("text", { x: 765, y: 76, "text-anchor": "middle", "font-size": 11, fill: "#0f766e", text: "rows in batch " + batchNo }, svg);
      lastOut.slice(0, 9).forEach(function (k, i) {
        var p = k.split("|");
        S("text", { x: 700, y: 102 + i * 18, "font-size": 11, fill: "#134e4a", "font-family": "JetBrains Mono, monospace", text: "HSET " + p[0] + " b" + p[1] }, svg);
      });
      if (lastOut.length > 9) S("text", { x: 765, y: 276, "text-anchor": "middle", "font-size": 11, fill: "#64748b", text: "+ " + (lastOut.length - 9) + " more" }, svg);
      var note = { update: "update: only rows changed in this batch", complete: "complete: the whole table, every batch", append: "append: only buckets behind the watermark, once" }[mode];
      S("text", { x: 430, y: 310, "text-anchor": "middle", "font-size": 12, fill: "#334155", text: note }, svg);
      stats.set("batch", batchNo); stats.set("rows", lastOut.length); stats.set("total", written); stats.set("offset", offset);
    }
    function tick(dt) {
      if (!playing) return;
      clock += dt; sinceTrigger += dt;
      if (flash > 0) flash = Math.max(0, flash - dt);
      bucket = Math.floor(clock / 6);
      var changed = false;
      while (clock >= nextArrival) {
        buffer.push({ off: offset + buffer.length, acct: accounts[Math.floor(rnd() * accounts.length)], amt: Math.round(500 + rnd() * 20000), bucket: bucket });
        nextArrival += (-Math.log(1 - rnd()) / rate);
        changed = true;
      }
      if (sinceTrigger >= trigger) { sinceTrigger = 0; runBatch(); changed = true; }
      draw();
      if (clock > 90) reset();
    }
    var playBtn = Sim.button("Pause", function () { playing = !playing; playBtn.textContent = playing ? "Pause" : "Play"; });
    body.appendChild(Sim.h("div", { class: "sim-controls" }, [
      playBtn, Sim.button("Restart", reset),
      Sim.select("Output mode", [["update", "update (ours)"], ["append", "append"], ["complete", "complete"]], mode, function (v) { mode = v; reset(); }),
      Sim.slider("Trigger", 1, 6, 1, trigger, function (v) { trigger = v; }, function (v) { return v + " s"; }),
      Sim.slider("Events per second", 0.5, 6, 0.5, rate, function (v) { rate = v; }, function (v) { return v + "/s"; })
    ]));
    body.appendChild(svg);
    body.appendChild(stats);
    body.appendChild(Sim.h("p", { class: "sim-note", text: "In the simulation a bucket lasts 6 seconds and the watermark trails by one bucket. Compare the 'rows written in total' after a minute: complete mode writes far more, append writes later. The committed offset is what the checkpoint stores, so a restarted job continues from there." }));
    reset();
    Sim.loop(body, tick);
  }
});
