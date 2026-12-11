/* Deployment + Service + HPA: traffic drives CPU, the HPA computes desired replicas, pods start, become ready, and join the Service. Kill a pod to watch the controller replace it. */
Sim.register("k8s", {
  title: "Deployment, Service and autoscaler",
  intro: "A Service spreads traffic across ready scoring pods. Each pod requests 0.5 CPU and handles about 200 requests per second at 70%. The HPA checks every 15 seconds and sets replicas = ceil(current × utilisation ÷ 70%), between 2 and 6. New pods need time to start and load the model before they pass readiness.",
  mount: function (body) {
    var S = Sim.s, PER = 200 / 0.7, CHECK = 15, START = 20;
    var svg = Sim.svg(860, 320);
    var stats = Sim.stats([["load", "Traffic"], ["util", "Avg CPU vs request"], ["rep", "Replicas: ready / desired"], ["hpa", "Next HPA check"]]);
    var log = Sim.log();
    var traffic, pods, desired, clock, nextCheck, id, playing = true;
    function newPod(ready) { id++; return { id: "scoring-" + (1000 + id * 7919 % 9000).toString(36), age: ready ? START : 0, ready: !!ready, dying: 0 }; }
    function reset() { id = 0; traffic = 300; clock = 0; nextCheck = CHECK; desired = 2; pods = [newPod(true), newPod(true)]; log.clear(); log.add("deployment/scoring: 2/2 ready"); draw(); }
    function readyPods() { return pods.filter(function (p) { return p.ready && !p.dying; }); }
    function util() { var r = readyPods().length; return r ? traffic / (r * PER) : 9.99; }
    function tick(dt) {
      if (!playing) return;
      var t = dt * 4; clock += t;
      pods.forEach(function (p) {
        if (p.dying) { p.dying += t; return; }
        p.age += t;
        if (!p.ready && p.age >= START) { p.ready = true; log.add(p.id + ": readiness passed, added to Service endpoints"); }
      });
      pods = pods.filter(function (p) { return !p.dying || p.dying < 3; });
      var live = pods.filter(function (p) { return !p.dying; });
      while (live.length < desired) { var np = newPod(false); pods.push(np); live.push(np); log.add("controller: " + live.length + "/" + desired + " → created " + np.id); }
      while (live.length > desired) { var victim = live.pop(); victim.dying = 0.01; log.add("controller: scaling down, terminating " + victim.id, "muted"); }
      if (clock >= nextCheck) {
        nextCheck = clock + CHECK;
        var cur = live.length, u = util() * 100, want = Math.min(6, Math.max(2, Math.ceil(cur * Math.min(u, 400) / 70)));
        if (want !== desired) log.add("HPA: ceil(" + cur + " × " + u.toFixed(0) + "% / 70%) → " + want + " replicas");
        desired = want;
      }
      draw();
    }
    function draw() {
      while (svg.firstChild) svg.removeChild(svg.firstChild);
      var u = util();
      S("rect", { x: 20, y: 120, width: 140, height: 70, rx: 14, fill: "#4f46e5" }, svg);
      S("text", { x: 90, y: 150, "text-anchor": "middle", "font-size": 13, "font-weight": 700, fill: "#fff", text: "traffic" }, svg);
      S("text", { x: 90, y: 172, "text-anchor": "middle", "font-size": 13, fill: "#e0e7ff", text: traffic + " req/s" }, svg);
      S("rect", { x: 200, y: 110, width: 130, height: 90, rx: 14, fill: "#fff", stroke: "#4f46e5", "stroke-width": 2 }, svg);
      S("text", { x: 265, y: 146, "text-anchor": "middle", "font-size": 13, "font-weight": 700, fill: "#3730a3", text: "Service" }, svg);
      S("text", { x: 265, y: 166, "text-anchor": "middle", "font-size": 11, fill: "#4338ca", text: "scoring:8000" }, svg);
      S("text", { x: 265, y: 184, "text-anchor": "middle", "font-size": 10, fill: "#6366f1", text: readyPods().length + " endpoints" }, svg);
      S("line", { x1: 160, x2: 200, y1: 155, y2: 155, stroke: "#94a3b8", "stroke-width": 2 }, svg);
      pods.forEach(function (p, i) {
        var col = i % 3, row = Math.floor(i / 3), x = 380 + col * 158, y = 26 + row * 92;
        var fill = p.dying ? "#e2e8f0" : p.ready ? "#0284c7" : "#fef3c7", tc = p.dying ? "#64748b" : p.ready ? "#fff" : "#92400e";
        if (p.ready && !p.dying) S("line", { x1: 330, y1: 155, x2: x, y2: y + 40, stroke: "#c7d2fe", "stroke-width": 2 }, svg);
        S("rect", { x: x, y: y, width: 144, height: 82, rx: 12, fill: fill, stroke: p.ready ? "none" : "#d97706" }, svg);
        S("text", { x: x + 72, y: y + 20, "text-anchor": "middle", "font-size": 12, "font-weight": 700, fill: tc, text: p.id }, svg);
        var st = p.dying ? "Terminating" : p.ready ? "Running, Ready" : "Starting: loading model";
        S("text", { x: x + 72, y: y + 36, "text-anchor": "middle", "font-size": 10, fill: tc, text: st }, svg);
        if (!p.ready && !p.dying) {
          S("rect", { x: x + 14, y: y + 46, width: 116, height: 10, rx: 5, fill: "#fde68a" }, svg);
          S("rect", { x: x + 14, y: y + 46, width: 116 * Math.min(1, p.age / START), height: 10, rx: 5, fill: "#d97706" }, svg);
        } else if (!p.dying) {
          var pu = Math.min(1.6, u);
          S("rect", { x: x + 14, y: y + 46, width: 116, height: 10, rx: 5, fill: "rgba(255,255,255,.3)" }, svg);
          S("rect", { x: x + 14, y: y + 46, width: 116 * Math.min(1, pu / 1.6), height: 10, rx: 5, fill: pu > 0.9 ? "#fda4af" : "#bbf7d0" }, svg);
          S("line", { x1: x + 14 + 116 * (0.7 / 1.6), x2: x + 14 + 116 * (0.7 / 1.6), y1: y + 42, y2: y + 60, stroke: "#fff", "stroke-width": 2 }, svg);
          S("text", { x: x + 72, y: y + 72, "text-anchor": "middle", "font-size": 10, fill: tc, text: "CPU " + (pu * 100).toFixed(0) + "% of request" }, svg);
          var kill = S("text", { x: x + 136, y: y + 18, "text-anchor": "end", "font-size": 14, "font-weight": 800, fill: "#fecdd3", style: "cursor:pointer", text: "×" }, svg);
          kill.addEventListener("pointerdown", function () { p.dying = 0.01; log.add("you: kubectl delete pod " + p.id); });
        }
      });
      S("text", { x: 20, y: 310, "font-size": 11, fill: "#64748b", text: "click × on a pod to delete it · white tick on the CPU bar = 70% target" }, svg);
      stats.set("load", traffic + " req/s"); stats.set("util", (Math.min(u, 9.99) * 100).toFixed(0) + "%");
      stats.set("rep", readyPods().length + " / " + desired); stats.set("hpa", Math.max(0, nextCheck - clock).toFixed(0) + " s");
    }
    var playBtn = Sim.button("Pause", function () { playing = !playing; playBtn.textContent = playing ? "Pause" : "Play"; });
    body.appendChild(Sim.h("div", { class: "sim-controls" }, [
      Sim.slider("Traffic", 100, 1800, 50, 300, function (v) { traffic = v; }, function (v) { return v + " req/s"; }),
      playBtn, Sim.button("Reset", reset)
    ]));
    body.appendChild(svg);
    body.appendChild(stats);
    body.appendChild(log);
    body.appendChild(Sim.h("p", { class: "sim-note", text: "Push traffic to 1,000: CPU jumps past 100%, the HPA asks for more pods, and for about 20 seconds the old pods run hot while new ones start. That delay is why the target is 70%, not 100%. Simulated time runs 4× faster than real time." }));
    reset();
    Sim.loop(body, tick);
  }
});
