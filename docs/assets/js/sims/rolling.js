/* The _rolling algorithm on a tiny example: composite keys, a sorted bucket table, prefix sums, two binary searches. */
Sim.register("rolling", {
  title: "Inside _rolling: point-in-time window totals with two binary searches",
  intro: "Two accounts, 1-minute buckets and a 5-minute window (the platform uses 60 minutes, same idea). Move the event time and pick the account. Only buckets that closed before the event, and started inside the window, are counted.",
  mount: function (body) {
    var S = Sim.s, B = 60, W = 300;
    var events = [
      ["A", 15, 100], ["A", 40, 50], ["A", 130, 200], ["A", 150, 20], ["A", 290, 75], ["A", 410, 300], ["A", 470, 60], ["A", 610, 40],
      ["B", 70, 500], ["B", 200, 80], ["B", 330, 120], ["B", 545, 90]
    ];
    var keyOf = { A: 0, B: 1 };
    var buckets = events.map(function (e) { return Math.floor(e[1] / B); });
    var base = Math.min.apply(null, buckets);
    var maxRel = Math.max.apply(null, buckets) - base;
    var span = maxRel + W / B + 3;
    var groups = {};
    events.forEach(function (e, i) {
      var comp = keyOf[e[0]] * span + (buckets[i] - base);
      groups[comp] = groups[comp] || { comp: comp, acct: e[0], bucket: buckets[i], cnt: 0, sum: 0 };
      groups[comp].cnt++; groups[comp].sum += e[2];
    });
    var table = Object.keys(groups).map(Number).sort(function (a, b) { return a - b; }).map(function (k) { return groups[k]; });
    var cCum = [0], sCum = [0];
    table.forEach(function (r) { cCum.push(cCum[cCum.length - 1] + r.cnt); sCum.push(sCum[sCum.length - 1] + r.sum); });
    var comps = table.map(function (r) { return r.comp; });
    function ss(x, side) { var lo = 0, hi = comps.length; while (lo < hi) { var m = (lo + hi) >> 1; if (side === "left" ? comps[m] < x : comps[m] <= x) lo = m + 1; else hi = m; } return lo; }

    var acct = "A", ts = 335;
    var svg = Sim.svg(860, 190);
    var tableBox = Sim.h("div");
    var calc = Sim.h("pre"); calc.style.cssText = "font-size:12.5px;margin:12px 0 0;white-space:pre-wrap";
    function draw() {
      while (svg.firstChild) svg.removeChild(svg.firstChild);
      var x0 = 92, px = 750 / 660;
      var sx = function (t) { return x0 + t * px; };
      var hi = Math.floor(ts / B) - 1, lo = Math.ceil((ts - W) / B);
      ["A", "B"].forEach(function (a, row) {
        var y = 40 + row * 70;
        S("text", { x: 10, y: y + 24, "font-size": 13, "font-weight": 700, fill: a === acct ? "#4f46e5" : "#94a3b8", text: "account " + a }, svg);
        for (var b = 0; b < 11; b++) {
          var vis = a === acct && b >= lo && b <= hi;
          var open = a === acct && b === Math.floor(ts / B);
          S("rect", { x: sx(b * B) + 1, y: y, width: B * px - 2, height: 40, rx: 5, fill: vis ? "#c7d2fe" : open ? "#fde68a" : "#f1f5f9", stroke: vis ? "#4f46e5" : "none" }, svg);
          if (row === 1) S("text", { x: sx(b * B + 30), y: y + 60, "text-anchor": "middle", "font-size": 10, fill: "#64748b", text: "bucket " + b }, svg);
        }
        events.filter(function (e) { return e[0] === a; }).forEach(function (e) {
          S("circle", { cx: sx(e[1]), cy: y + 20, r: 5 + Math.sqrt(e[2]) / 4, fill: "#0d9488", opacity: 0.85 }, svg);
        });
      });
      var y0 = acct === "A" ? 40 : 110;
      S("line", { x1: sx(ts), x2: sx(ts), y1: y0 - 12, y2: y0 + 52, stroke: "#e11d48", "stroke-width": 3 }, svg);
      S("text", { x: sx(ts), y: y0 - 16, "text-anchor": "middle", "font-size": 11, "font-weight": 700, fill: "#e11d48", text: "event at t=" + ts + "s" }, svg);
      S("line", { x1: sx(Math.max(0, ts - W)), x2: sx(ts), y1: y0 + 46, y2: y0 + 46, stroke: "#e11d48", "stroke-dasharray": "4 3" }, svg);

      var k = keyOf[acct] * span;
      var iHi = ss(k + hi - base, "right"), iLo = Math.min(ss(k + lo - base, "left"), iHi);
      var rows = table.map(function (r, i) {
        var inside = i >= iLo && i < iHi;
        return "<tr style='background:" + (inside ? "#e0e7ff" : "transparent") + "'><td>" + i + "</td><td><b>" + r.comp + "</b></td><td>" + r.acct + "</td><td>" + r.bucket + "</td><td>" + r.cnt + "</td><td>" + r.sum + "</td><td>" + cCum[i + 1] + "</td><td>" + sCum[i + 1] + "</td></tr>";
      }).join("");
      tableBox.innerHTML = "<table><thead><tr><th>row</th><th>comp = key×" + span + "+bucket</th><th>acct</th><th>bucket</th><th>count</th><th>sum</th><th>count prefix</th><th>sum prefix</th></tr></thead><tbody><tr><td>-</td><td colspan=5 style='color:#64748b'>(prefix arrays start with a 0)</td><td>0</td><td>0</td></tr>" + rows + "</tbody></table>";
      var cnt = cCum[iHi] - cCum[iLo], sum = sCum[iHi] - sCum[iLo];
      calc.textContent =
        "hi = floor(" + ts + "/60) - 1 = " + hi + "      (last CLOSED bucket; the event's own bucket " + Math.floor(ts / B) + " is still open)\n" +
        "lo = ceil((" + ts + " - 300)/60) = " + lo + "      (first bucket starting inside the window)\n" +
        "k  = key(" + acct + ") × span = " + keyOf[acct] + " × " + span + " = " + k + "\n" +
        "i_hi = searchsorted(comp, k+hi=" + (k + hi - base) + ", 'right') = " + iHi + "\n" +
        "i_lo = searchsorted(comp, k+lo=" + (k + lo - base) + ", 'left')  = " + iLo + "\n" +
        "count = cprefix[" + iHi + "] - cprefix[" + iLo + "] = " + cCum[iHi] + " - " + cCum[iLo] + " = " + cnt + "\n" +
        "sum   = sprefix[" + iHi + "] - sprefix[" + iLo + "] = " + sCum[iHi] + " - " + sCum[iLo] + " = " + sum;
    }
    body.appendChild(Sim.h("div", { class: "sim-controls" }, [
      Sim.select("Account", [["A", "A"], ["B", "B"]], acct, function (v) { acct = v; draw(); }),
      Sim.slider("Event time (s)", 0, 659, 1, ts, function (v) { ts = v; draw(); })
    ]));
    body.appendChild(svg);
    body.appendChild(tableBox);
    body.appendChild(calc);
    draw();
  }
});
