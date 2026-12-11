/* One request through the scoring service as a latency waterfall, with failure toggles and inline vs background shadow scoring. */
Sim.register("request", {
  title: "One request through the scoring service",
  intro: "Send a payment and watch each step of the /score handler on a timeline, in milliseconds. Make Redis slow or unavailable, unload the champion, or move the shadow score into the request path, and see what the caller experiences.",
  mount: function (body) {
    var S = Sim.s;
    var svg = Sim.svg(860, 300);
    var stats = Sim.stats([["status", "HTTP status"], ["lat", "Caller waited"], ["after", "Work after response"], ["n", "Requests sent"]]);
    var redisMs = 0.8, redisDown = false, noModel = false, inline = false, sent = 0, anim = 0, plan = null;
    function build() {
      var steps = [], t = 0;
      function add(name, ms, col, after) { steps.push({ name: name, t0: t, ms: ms, col: col, after: !!after }); t += ms; }
      add("network in + HTTP parse (uvicorn)", 0.35, "#94a3b8");
      add("Pydantic validation", 0.05, "#7c3aed");
      if (noModel) { add("no champion → HTTPException(503)", 0.02, "#e11d48"); return { steps: steps, status: 503, wait: t + 0.3, after: 0 }; }
      if (redisDown) { add("Redis HMGET ×4 … socket timeout", 250, "#e11d48"); add("HTTPException(503)", 0.02, "#e11d48"); return { steps: steps, status: 503, wait: t + 0.3, after: 0 }; }
      add("Redis HMGET ×4 (one pipeline)", redisMs, "#dc2626");
      add("online_features + to_vector", 0.06, "#d97706");
      add("champion.predict", 0.25, "#0d9488");
      add("_record + metrics", 0.02, "#0284c7");
      if (inline) add("challenger.predict (inline!)", 0.3, "#f59e0b");
      add("serialise JSON + network out", 0.3, "#94a3b8");
      var wait = t, after = 0;
      if (!inline) { steps.push({ name: "shadow_score (background task)", t0: t, ms: 0.3, col: "#f59e0b", after: true }); after = 0.3; }
      return { steps: steps, status: 200, wait: wait, after: after };
    }
    function send() { plan = build(); anim = 0; sent++; draw(); }
    function draw() {
      while (svg.firstChild) svg.removeChild(svg.firstChild);
      if (!plan) {
        S("text", { x: 430, y: 150, "text-anchor": "middle", "font-size": 15, fill: "#64748b", text: "Press “Send payment” to trace a request" }, svg);
        return;
      }
      var total = plan.wait + plan.after, scale = plan.steps.some(function (s) { return s.ms > 100; }) ? "log" : "lin";
      var X0 = 300, X1 = 830;
      function px(ms) { return scale === "lin" ? X0 + ms / Math.max(total, 0.001) * (X1 - X0) : X0 + Math.log10(1 + ms * 10) / Math.log10(1 + total * 10) * (X1 - X0); }
      S("text", { x: X0, y: 20, "font-size": 11, fill: "#64748b", text: scale === "log" ? "time (log scale, ms)" : "time (ms)" }, svg);
      plan.steps.forEach(function (st, i) {
        var y = 34 + i * 26, a = px(st.t0), b = px(st.t0 + st.ms), shown = Math.min(1, Math.max(0, (anim * total - st.t0) / st.ms));
        S("text", { x: X0 - 10, y: y + 14, "text-anchor": "end", "font-size": 12, fill: st.after ? "#b45309" : "#334155", text: st.name }, svg);
        S("rect", { x: a, y: y + 2, width: Math.max(3, (b - a) * shown), height: 16, rx: 4, fill: st.col, opacity: st.after ? 0.7 : 1 }, svg);
        if (shown >= 1) S("text", { x: Math.max(b, a + 3) + 6, y: y + 14, "font-size": 11, fill: "#475569", text: st.ms >= 1 ? st.ms.toFixed(1) + " ms" : (st.ms * 1000).toFixed(0) + " µs" }, svg);
      });
      var ry = 34 + plan.steps.length * 26 + 6, rx = px(plan.wait);
      S("line", { x1: rx, x2: rx, y1: 26, y2: ry, stroke: plan.status === 200 ? "#0d9488" : "#e11d48", "stroke-width": 2, "stroke-dasharray": "5 4" }, svg);
      S("text", { x: rx, y: ry + 16, "text-anchor": "middle", "font-size": 12, "font-weight": 700, fill: plan.status === 200 ? "#0d9488" : "#e11d48", text: "response sent: " + plan.status }, svg);
      var msg = plan.status === 503 ? (noModel ? "The caller gets 503 at once: fail fast, let it fall back." : "The caller waited 250 ms for the socket timeout, then got 503.") : inline ? "The challenger now adds its time to every caller's latency." : "The challenger ran after the response: the caller never waited for it.";
      S("text", { x: 430, y: 288, "text-anchor": "middle", "font-size": 13, "font-weight": 700, fill: "#334155", text: msg }, svg);
      stats.set("status", plan.status); stats.set("lat", plan.wait.toFixed(2) + " ms"); stats.set("after", plan.after ? plan.after.toFixed(2) + " ms" : "none"); stats.set("n", sent);
    }
    function toggle(label, get, set) {
      var b = Sim.button(label + ": " + (get() ? "on" : "off"), function () { set(!get()); b.textContent = label + ": " + (get() ? "on" : "off"); send(); });
      return b;
    }
    body.appendChild(Sim.h("div", { class: "sim-controls" }, [
      Sim.button("Send payment", send, true),
      toggle("Redis down", function () { return redisDown; }, function (v) { redisDown = v; }),
      toggle("No champion", function () { return noModel; }, function (v) { noModel = v; }),
      toggle("Shadow inline", function () { return inline; }, function (v) { inline = v; }),
      Sim.slider("Redis round trip", 0.2, 20, 0.2, redisMs, function (v) { redisMs = v; send(); }, function (v) { return v.toFixed(1) + " ms"; })
    ]));
    body.appendChild(svg);
    body.appendChild(stats);
    body.appendChild(Sim.h("p", { class: "sim-note", text: "Step times are typical values for one request on a laptop, not measurements. In the real platform p95 is about 48 ms at 500 events per second because requests queue behind each other under load; Chapter 19 explains why." }));
    send();
    Sim.loop(body, function (dt) { if (plan && anim < 1) { anim = Math.min(1, anim + dt * 1.2); draw(); } });
  }
});
