/* A pretend scoring API with the same routes, validation rules and status codes as src/fraud/serving/app.py. */
Sim.register("http", {
  title: "Send HTTP requests to a pretend scoring service",
  intro: "Pick a preset or edit the request, then press Send. The rules match the real service: Pydantic validation, 422 for bad bodies, 503 when a dependency is missing.",
  mount: function (body) {
    var valid = { tx_id: "t1", ts: 1765459200, type: "TRANSFER", amount: 181000, name_orig: "C1231006815", old_balance_orig: 181000, new_balance_orig: 0, name_dest: "C1666544295", old_balance_dest: 0, new_balance_dest: 0 };
    var presets = {
      valid: ["POST", "/score", valid],
      payment: ["POST", "/score", Object.assign({}, valid, { type: "PAYMENT", amount: 120, new_balance_orig: 180880, name_dest: "M5521" })],
      missing: ["POST", "/score", { tx_id: "t2", ts: 1765459200, type: "TRANSFER", amount: 50 }],
      negative: ["POST", "/score", Object.assign({}, valid, { amount: -5 })],
      text: ["POST", "/score", Object.assign({}, valid, { amount: "lots" })],
      get: ["GET", "/score", null],
      health: ["GET", "/healthz", null],
      ready: ["GET", "/readyz", null],
      models: ["GET", "/models", null],
      typo: ["GET", "/scroe", null]
    };
    var state = { redis: true, model: true };
    var method = Sim.h("select", {}, ["GET", "POST"].map(function (m) { return Sim.h("option", { value: m, text: m }); }));
    var path = Sim.h("input", { type: "text", value: "/score" });
    path.style.cssText = "font-family:var(--mono);padding:6px 8px;border-radius:8px;border:1px solid var(--line);background:var(--paper);color:var(--ink);width:160px";
    var ta = Sim.h("textarea", { rows: 9, spellcheck: "false" });
    ta.style.cssText = "width:100%;font-family:var(--mono);font-size:12.5px;padding:10px;border-radius:10px;border:1px solid var(--line);background:var(--code-bg);color:var(--ink)";
    var resp = Sim.h("pre");
    resp.style.cssText = "margin:0;min-height:120px;font-size:12.5px;white-space:pre-wrap";
    var status = Sim.h("div");
    status.style.cssText = "font-weight:700;margin:12px 0 6px";
    function load(k) {
      var p = presets[k];
      method.value = p[0]; path.value = p[1];
      ta.value = p[2] ? JSON.stringify(p[2], null, 2) : "";
    }
    function respond(code, text, obj) {
      var colors = { 2: "#059669", 4: "#d97706", 5: "#dc2626" };
      status.textContent = "HTTP/1.1 " + code + " " + text;
      status.style.color = colors[String(code)[0]];
      resp.textContent = "content-type: application/json\n\n" + JSON.stringify(obj, null, 2);
    }
    function score(tx) {
      var drain = tx.old_balance_orig > 0 && tx.amount >= tx.old_balance_orig;
      var errOrig = tx.old_balance_orig - tx.amount - tx.new_balance_orig;
      var s = 0.01;
      if (tx.type === "TRANSFER" || tx.type === "CASH_OUT") s += 0.18;
      if (drain) s += 0.55;
      if (Math.abs(errOrig) > 1) s += 0.08;
      if (tx.amount > 100000) s += 0.08;
      return Math.min(0.99, s);
    }
    function send() {
      var m = method.value, p = path.value.trim();
      var routes = { "/score": "POST", "/healthz": "GET", "/readyz": "GET", "/models": "GET", "/metrics": "GET", "/docs": "GET" };
      if (!routes[p]) return respond(404, "Not Found", { detail: "Not Found" });
      if (routes[p] !== m) return respond(405, "Method Not Allowed", { detail: "Method Not Allowed" });
      if (p === "/healthz") return respond(200, "OK", { status: "ok" });
      if (p === "/readyz") return state.redis && state.model ? respond(200, "OK", { status: "ready" }) : respond(503, "Service Unavailable", { detail: "not ready" });
      if (p === "/models") return respond(200, "OK", state.model ? { champion: { version: "3", threshold: 0.41 }, challenger: { version: "4", threshold: 0.38 } } : {});
      if (p === "/metrics" || p === "/docs") return respond(200, "OK", { note: "the real service returns " + (p === "/docs" ? "an interactive HTML page" : "Prometheus text format") + " here" });
      var tx;
      try { tx = JSON.parse(ta.value || "null"); } catch (e) {
        return respond(422, "Unprocessable Entity", { detail: [{ type: "json_invalid", loc: ["body", 0], msg: "JSON decode error" }] });
      }
      var spec = { tx_id: "str", ts: "float", type: "str", amount: "float", name_orig: "str", old_balance_orig: "float?", new_balance_orig: "float?", name_dest: "str", old_balance_dest: "float?", new_balance_dest: "float?" };
      var errors = [];
      if (!tx || typeof tx !== "object") return respond(422, "Unprocessable Entity", { detail: [{ type: "model_attributes_type", loc: ["body"], msg: "Input should be a valid dictionary or object to extract fields from" }] });
      Object.keys(spec).forEach(function (k) {
        var t = spec[k], v = tx[k], optional = t.slice(-1) === "?";
        if (v === undefined) { if (!optional) errors.push({ type: "missing", loc: ["body", k], msg: "Field required" }); else tx[k] = 0; return; }
        if (t.indexOf("float") === 0) {
          var n = typeof v === "number" ? v : (typeof v === "string" && v.trim() !== "" && !isNaN(Number(v)) ? Number(v) : NaN);
          if (isNaN(n)) errors.push({ type: "float_parsing", loc: ["body", k], msg: "Input should be a valid number, unable to parse string as a number", input: v });
          else tx[k] = n;
        } else if (typeof v !== "string") errors.push({ type: "string_type", loc: ["body", k], msg: "Input should be a valid string", input: v });
      });
      if (!errors.length && tx.amount < 0) errors.push({ type: "greater_than_equal", loc: ["body", "amount"], msg: "Input should be greater than or equal to 0", input: tx.amount, ctx: { ge: 0 } });
      if (errors.length) return respond(422, "Unprocessable Entity", { detail: errors });
      if (!state.model) return respond(503, "Service Unavailable", { detail: "champion model not loaded" });
      if (!state.redis) return respond(503, "Service Unavailable", { detail: "feature store unavailable: Error 111 connecting to redis:6379. Connection refused." });
      var s = score(tx);
      respond(200, "OK", { tx_id: tx.tx_id, score: Number(s.toFixed(4)), is_fraud: s >= 0.41, threshold: 0.41, model_version: "3" });
    }
    var presetSel = Sim.select("Preset", [["valid", "Suspicious transfer"], ["payment", "Ordinary payment"], ["missing", "Missing fields"], ["negative", "Negative amount"], ["text", "Amount is text"], ["get", "GET /score"], ["health", "GET /healthz"], ["ready", "GET /readyz"], ["models", "GET /models"], ["typo", "Typo in path"]], "valid", load);
    var redisBox = Sim.h("input", { type: "checkbox", checked: "checked" });
    redisBox.addEventListener("change", function () { state.redis = redisBox.checked; });
    var modelBox = Sim.h("input", { type: "checkbox", checked: "checked" });
    modelBox.addEventListener("change", function () { state.model = modelBox.checked; });
    body.appendChild(Sim.h("div", { class: "sim-controls" }, [presetSel, Sim.h("label", {}, [redisBox, "Redis is up"]), Sim.h("label", {}, [modelBox, "Champion model loaded"])]));
    var line = Sim.h("div", { class: "sim-controls" }, [method, path, Sim.button("Send", send, true)]);
    body.appendChild(line);
    var grid = Sim.h("div", { class: "grid2" }, [
      Sim.h("div", {}, [Sim.h("div", { text: "Request body (JSON)", style: "font-weight:600;margin-bottom:6px" }), ta]),
      Sim.h("div", {}, [Sim.h("div", { text: "Response", style: "font-weight:600" }), status, resp])
    ]);
    body.appendChild(grid);
    load("valid");
    send();
  }
});
