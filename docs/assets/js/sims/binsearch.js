/* Binary search over a sorted array of timestamps, one comparison at a time. */
Sim.register("binsearch", {
  title: "Binary search, step by step",
  intro: "The array holds 64 sorted bucket numbers. Choose a target and press Step. Each step halves the part of the array that could still contain it.",
  mount: function (body) {
    var S = Sim.s, rnd = Sim.rng(11);
    var arr = [], v = 0;
    for (var i = 0; i < 64; i++) { v += 1 + Math.floor(rnd() * 4); arr.push(v); }
    var target = arr[41], lo, hi, mid, steps, done;
    var svg = Sim.svg(860, 170);
    var log = Sim.log(); log.style.height = "100px";
    var stats = Sim.stats([["steps", "Comparisons so far"], ["range", "Candidates left", "64"], ["linear", "A linear scan would need"]]);
    function reset() { lo = 0; hi = arr.length; mid = -1; steps = 0; done = false; log.clear(); log.add("searching for " + target + " (np.searchsorted side='left': first position with value >= target)", "hi"); draw(); }
    function step() {
      if (done) return;
      if (lo >= hi) { done = true; log.add("lo == hi == " + lo + ": insert position found. " + (arr[lo] === target ? "Value present at index " + lo + "." : "Value not present; it would go at index " + lo + "."), "ok"); draw(); return; }
      mid = (lo + hi) >> 1; steps++;
      if (arr[mid] < target) { log.add("step " + steps + ": arr[" + mid + "] = " + arr[mid] + " < " + target + "  → keep the right half [" + (mid + 1) + ", " + hi + ")", ""); lo = mid + 1; }
      else { log.add("step " + steps + ": arr[" + mid + "] = " + arr[mid] + " >= " + target + " → keep the left half [" + lo + ", " + mid + ")", ""); hi = mid; }
      draw();
    }
    function draw() {
      while (svg.firstChild) svg.removeChild(svg.firstChild);
      var w = 860 / 32;
      arr.forEach(function (x, i) {
        var row = i < 32 ? 0 : 1, col = i % 32;
        var inRange = i >= lo && i < hi;
        var fill = i === mid ? "#e11d48" : inRange ? "#c7d2fe" : "#f1f5f9";
        if (done && i === lo) fill = "#10b981";
        S("rect", { x: col * w + 1, y: 20 + row * 70, width: w - 2, height: 40, rx: 4, fill: fill }, svg);
        S("text", { x: col * w + w / 2, y: 45 + row * 70, "text-anchor": "middle", "font-size": 11, fill: inRange || i === mid ? "#1e1b4b" : "#94a3b8", text: x }, svg);
        if (i % 8 === 0) S("text", { x: col * w + 2, y: 14 + row * 70, "font-size": 9, fill: "#94a3b8", text: "[" + i + "]" }, svg);
      });
      stats.set("steps", steps);
      stats.set("range", Math.max(0, hi - lo));
      var lin = arr.findIndex(function (x) { return x >= target; });
      stats.set("linear", (lin < 0 ? arr.length : lin + 1) + " comparisons");
    }
    var sel = Sim.h("select", {});
    [3, 17, 41, 60, 63].forEach(function (i) { sel.appendChild(Sim.h("option", { value: arr[i], text: String(arr[i]) + " (present)" })); });
    sel.appendChild(Sim.h("option", { value: arr[25] + 0.5, text: (arr[25] + 0.5) + " (absent)" }));
    sel.value = String(target);
    sel.addEventListener("change", function () { target = Number(sel.value); reset(); });
    body.appendChild(Sim.h("div", { class: "sim-controls" }, [Sim.h("label", {}, ["Target ", sel]), Sim.button("Step", step, true), Sim.button("Run to the end", function () { for (var k = 0; k < 12; k++) step(); }), Sim.button("Reset", reset)]));
    body.appendChild(svg);
    body.appendChild(stats);
    body.appendChild(log);
    reset();
  }
});
