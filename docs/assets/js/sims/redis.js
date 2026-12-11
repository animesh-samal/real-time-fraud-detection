/* One account's 1-minute hash: buckets, the visible range for the 1-hour window, and field TTLs that clean up old buckets. Scaled: 1 "minute" = 1 bucket, window = 12 buckets. */
Sim.register("redis", {
  title: "Inside one Redis hash",
  intro: "This is the hash f:orig:C1048576:m, scaled down: the window is 12 buckets instead of 60, and each field lives for window + 2 buckets. Send payments, advance the clock, and watch which buckets an event can see (point-in-time rule) and when Redis expires them.",
  mount: function (body) {
    var S = Sim.s, WIN = 12, TTL = WIN + 2, NB = 22;
    var svg = Sim.svg(860, 300);
    var stats = Sim.stats([["now", "Current bucket"], ["cnt", "Feature: cnt (window)"], ["sum", "Feature: sum (window)"], ["fields", "Fields stored in hash"]]);
    var log = Sim.log();
    var now, hash, auto = false, acc = 0;
    function reset() {
      hash = {}; log.clear();
      [[3, 2, 1800], [5, 1, 640], [8, 3, 4200], [11, 1, 900], [13, 2, 2500]].forEach(function (p) { hash[p[0]] = { cnt: p[1], total: p[2], exp: p[0] + TTL }; });
      now = 14;
      log.add("> HGETALL f:orig:C1048576:m   (5 buckets from earlier payments)");
      draw();
    }
    function pay(amt) {
      var f = hash[now] || { cnt: 0, total: 0 };
      f.cnt++; f.total += amt; f.exp = now + TTL; hash[now] = f;
      log.add("> HSET f:orig:C1048576:m " + now + " \"" + f.cnt + ":" + f.total.toFixed(2) + "\"   HEXPIRE " + TTL);
      draw();
    }
    function advance() {
      now++;
      Object.keys(hash).forEach(function (b) { if (hash[b].exp <= now) { delete hash[b]; log.add("  (field " + b + " expired)", "muted"); } });
      draw();
    }
    function visible() { var hi = now - 1, lo = now - WIN + 1; return [lo, hi]; }
    function draw() {
      while (svg.firstChild) svg.removeChild(svg.firstChild);
      var first = Math.max(0, now - NB + 3), cw = 36, x0 = 30;
      var r = visible();
      S("text", { x: x0, y: 22, "font-size": 13, "font-weight": 700, fill: "#334155", text: "Buckets (fields) along time" }, svg);
      var vx1 = x0 + (r[0] - first) * cw, vx2 = x0 + (r[1] - first + 1) * cw;
      S("rect", { x: Math.max(x0 - 4, vx1 - 2), y: 36, width: vx2 - Math.max(x0 - 4, vx1 - 2) + 2, height: 170, rx: 10, fill: "rgba(79,70,229,.08)", stroke: "#4f46e5", "stroke-dasharray": "5 4" }, svg);
      S("text", { x: (Math.max(x0, vx1) + vx2) / 2, y: 222, "text-anchor": "middle", "font-size": 12, fill: "#4f46e5", "font-weight": 700, text: "bucket_range: what an event now can see" }, svg);
      var cnt = 0, sum = 0, maxT = 1;
      Object.keys(hash).forEach(function (b) { maxT = Math.max(maxT, hash[b].total); });
      for (var i = 0; i < NB; i++) {
        var b = first + i, x = x0 + i * cw, f = hash[b];
        var isNow = b === now;
        if (f) {
          var hgt = 20 + 110 * (f.total / maxT), inWin = b >= r[0] && b <= r[1];
          if (inWin) { cnt += f.cnt; sum += f.total; }
          var left = f.exp - now, fade = Math.max(0.25, Math.min(1, left / TTL));
          S("rect", { x: x + 4, y: 180 - hgt, width: cw - 8, height: hgt, rx: 5, fill: isNow ? "#d97706" : "#0d9488", opacity: fade }, svg);
          S("text", { x: x + cw / 2, y: 174 - hgt, "text-anchor": "middle", "font-size": 10, fill: "#0f172a", text: f.cnt }, svg);
          S("text", { x: x + cw / 2, y: 196, "text-anchor": "middle", "font-size": 9, fill: "#64748b", text: "ttl " + left }, svg);
        }
        S("text", { x: x + cw / 2, y: 244, "text-anchor": "middle", "font-size": 10, fill: isNow ? "#d97706" : "#64748b", "font-weight": isNow ? 800 : 400, text: b }, svg);
      }
      var nx = x0 + (now - first) * cw;
      S("line", { x1: nx, x2: nx, y1: 34, y2: 250, stroke: "#d97706", "stroke-width": 2 }, svg);
      S("text", { x: nx + 4, y: 48, "font-size": 11, fill: "#d97706", "font-weight": 700, text: "now (open bucket, excluded)" }, svg);
      S("text", { x: 430, y: 276, "text-anchor": "middle", "font-size": 12, fill: "#334155", text: "teal = closed bucket (fades as its TTL runs out)   ·   amber = the still-open current bucket" }, svg);
      stats.set("now", now); stats.set("cnt", cnt); stats.set("sum", Sim.fmt(sum)); stats.set("fields", Object.keys(hash).length);
    }
    var autoBtn = Sim.button("Auto-play: off", function () { auto = !auto; autoBtn.textContent = "Auto-play: " + (auto ? "on" : "off"); });
    body.appendChild(Sim.h("div", { class: "sim-controls" }, [
      Sim.button("Pay ₹500", function () { pay(500); }, true),
      Sim.button("Pay ₹25,000", function () { pay(25000); }),
      Sim.button("Advance one bucket", advance),
      autoBtn, Sim.button("Reset", reset)
    ]));
    body.appendChild(svg);
    body.appendChild(stats);
    body.appendChild(log);
    body.appendChild(Sim.h("p", { class: "sim-note", text: "Pay a few times, then advance: a payment only counts once its bucket has closed. Keep advancing: after 12 buckets it leaves the window, and two buckets later Redis deletes the field itself." }));
    reset();
    Sim.loop(body, function (dt) {
      if (!auto) return;
      acc += dt;
      if (acc > 0.9) { acc = 0; if (Math.random() < 0.55) pay(Math.random() < 0.15 ? 25000 : 500 + Math.round(Math.random() * 3000)); else advance(); }
    });
  }
});
