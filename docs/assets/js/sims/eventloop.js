/* Sync versus async on one thread: CPU slices cannot overlap, but waits can. */
Sim.register("eventloop", {
  title: "One thread, many requests: blocking versus async",
  intro: "Each request does 1 ms of CPU work, waits 6 ms for Redis, then does 1 ms more. Dark blocks use the CPU; light blocks are waiting. Switch modes and compare the total time.",
  mount: function (body) {
    var S = Sim.s, n = 6, mode = "async", wait = 6;
    var svg = Sim.svg(860, 320);
    var stats = Sim.stats([["total", "Time to finish all", "0 ms"], ["tput", "Requests per second", "0"], ["busy", "CPU busy", "0%"]]);
    function schedule() {
      var segs = [];
      if (mode === "sync") {
        var t = 0;
        for (var i = 0; i < n; i++) {
          segs.push([i, t, t + 1, "cpu"]); segs.push([i, t + 1, t + 1 + wait, "wait-block"]); segs.push([i, t + 1 + wait, t + 2 + wait, "cpu"]);
          t += 2 + wait;
        }
        return { segs: segs, end: t };
      }
      var tasks = [];
      for (var j = 0; j < n; j++) tasks.push({ id: j, stage: 0, ready: 0 });
      var now = 0, end = 0;
      while (tasks.some(function (k) { return k.stage < 2; })) {
        var ready = tasks.filter(function (k) { return k.stage < 2 && k.ready <= now; }).sort(function (a, b) { return a.ready - b.ready || a.id - b.id; });
        if (!ready.length) { now = Math.min.apply(null, tasks.filter(function (k) { return k.stage < 2; }).map(function (k) { return k.ready; })); continue; }
        var k = ready[0];
        segs.push([k.id, now, now + 1, "cpu"]);
        now += 1;
        if (k.stage === 0) { segs.push([k.id, now, now + wait, "wait"]); k.ready = now + wait; k.stage = 1; }
        else { k.stage = 2; end = Math.max(end, now); }
      }
      return { segs: segs, end: end };
    }
    var cursor, sched, anim = 0;
    function draw() {
      while (svg.firstChild) svg.removeChild(svg.firstChild);
      sched = schedule();
      var maxT = Math.max(sched.end, 20), x0 = 110, w = 720, rowH = Math.min(34, 240 / n);
      var sx = function (t) { return x0 + (t / maxT) * w; };
      for (var t = 0; t <= maxT; t += maxT > 60 ? 10 : 5) {
        S("line", { x1: sx(t), x2: sx(t), y1: 20, y2: 30 + n * rowH, stroke: "#e2e8f0" }, svg);
        S("text", { x: sx(t), y: 45 + n * rowH, "text-anchor": "middle", "font-size": 11, fill: "#64748b", text: t + " ms" }, svg);
      }
      for (var i = 0; i < n; i++) S("text", { x: 10, y: 30 + i * rowH + rowH / 2 + 4, "font-size": 12, fill: "#334155", text: "request " + (i + 1) }, svg);
      sched.segs.forEach(function (s) {
        var col = s[3] === "cpu" ? "#4f46e5" : s[3] === "wait" ? "#a5b4fc" : "#fca5a5";
        S("rect", { x: sx(s[1]), y: 26 + s[0] * rowH, width: Math.max(1, sx(s[2]) - sx(s[1]) - 1), height: rowH - 8, rx: 3, fill: col }, svg);
      });
      cursor = S("line", { x1: x0, x2: x0, y1: 15, y2: 30 + n * rowH, stroke: "#e11d48", "stroke-width": 2 }, svg);
      cursor.sx = sx; cursor.maxT = maxT;
      S("rect", { x: 110, y: 300, width: 12, height: 12, fill: "#4f46e5" }, svg); S("text", { x: 128, y: 310, "font-size": 12, fill: "#334155", text: "CPU work (holds the thread)" }, svg);
      S("rect", { x: 330, y: 300, width: 12, height: 12, fill: mode === "sync" ? "#fca5a5" : "#a5b4fc" }, svg);
      S("text", { x: 348, y: 310, "font-size": 12, fill: "#334155", text: mode === "sync" ? "waiting while blocking the thread" : "awaiting Redis (thread free for others)" }, svg);
      stats.set("total", sched.end + " ms");
      stats.set("tput", Sim.fmt((n / sched.end) * 1000));
      stats.set("busy", Math.round(((2 * n) / sched.end) * 100) + "%");
      anim = 0;
    }
    body.appendChild(Sim.h("div", { class: "sim-controls" }, [
      Sim.select("Mode", [["async", "async def + await"], ["sync", "blocking (no await)"]], mode, function (v) { mode = v; draw(); }),
      Sim.slider("Concurrent requests", 1, 10, 1, n, function (v) { n = v; draw(); }),
      Sim.slider("Redis wait (ms)", 1, 15, 1, wait, function (v) { wait = v; draw(); })
    ]));
    body.appendChild(svg);
    body.appendChild(stats);
    body.appendChild(Sim.h("p", { class: "sim-note", text: "Try 10 requests: blocking takes 80 ms, async about 20 ms. Then set the wait to 1 ms: when work is mostly CPU, async gains little, and only more processes (uvicorn --workers) help." }));
    draw();
    Sim.loop(body, function (dt) {
      if (!sched) return;
      anim += dt * (cursor.maxT / 3);
      if (anim > cursor.maxT + 5) anim = 0;
      var x = cursor.sx(Math.min(anim, cursor.maxT));
      cursor.setAttribute("x1", x); cursor.setAttribute("x2", x);
    });
  }
});
