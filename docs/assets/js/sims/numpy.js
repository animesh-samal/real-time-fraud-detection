/* Column-at-a-time operations on a tiny transaction table, using the platform's real feature expressions. */
Sim.register("numpy", {
  title: "Whole-column operations on a tiny transaction table",
  intro: "Pick an expression. In 'Python loop' mode the result is computed one row at a time; in 'vectorised' mode NumPy does the whole column in one call. Same answer, very different speed at a million rows.",
  mount: function (body) {
    var rows = [
      ["PAYMENT", 120.5, 5000, 4879.5], ["TRANSFER", 181000, 181000, 0], ["CASH_OUT", 900, 2500, 1600], ["CASH_IN", 3000, 100, 3100],
      ["TRANSFER", 25000, 80000, 0], ["PAYMENT", 49.99, 0, 0], ["DEBIT", 300, 1200, 900], ["CASH_OUT", 60000, 60000, 0]
    ];
    var codes = { PAYMENT: 0, TRANSFER: 1, CASH_OUT: 2, DEBIT: 3, CASH_IN: 4 };
    var exprs = {
      log: ["np.log1p(amount)", function (r) { return Math.log1p(Math.max(r[1], 0)).toFixed(3); }, "log_amount: squashes huge amounts onto an even scale"],
      drain: ["((obo > 0) & (amount >= obo)).astype(float)", function (r) { return r[2] > 0 && r[1] >= r[2] ? "1.0" : "0.0"; }, "drains_account: the payment took everything the sender had"],
      err: ["obo - amount - nbo", function (r) { return (r[2] - r[1] - r[3]).toFixed(2); }, "orig_balance_error: zero in a consistent ledger; PaySim's inconsistencies are informative"],
      where: ["np.where(type == 'CASH_IN', obo + amount, np.maximum(obo - amount, 0))", function (r) { return (r[0] === "CASH_IN" ? r[2] + r[1] : Math.max(r[2] - r[1], 0)).toFixed(2); }, "how paysim.py computes the sender's new balance"],
      map: ["df['type'].map(TX_TYPE_CODE).fillna(-1)", function (r) { return String(codes[r[0]]); }, "type_code: models need numbers, not words"],
      mask: ["amount > 10_000", function (r) { return r[1] > 10000 ? "True" : "False"; }, "a boolean mask; mask.sum() counts the Trues"]
    };
    var key = "drain", mode = "vector", anim = -1, timer = null;
    var table = Sim.h("div");
    var note = Sim.h("p", { class: "sim-note" });
    var code = Sim.h("pre"); code.style.cssText = "font-size:12.5px;margin:0 0 10px";
    var groupBox = Sim.h("div"); groupBox.style.marginTop = "12px";
    function render() {
      var e = exprs[key];
      code.textContent = (mode === "loop" ? "out = []\nfor row in rows:      # one interpreted Python step per row\n    out.append(...)    # the same formula, for one row's values" : "out = " + e[0] + "      # one call, all rows");
      var head = "<tr><th>#</th><th>type</th><th>amount</th><th>obo (old balance)</th><th>nbo (new balance)</th><th style='color:var(--accent)'>out</th></tr>";
      var body = rows.map(function (r, i) {
        var shown = mode === "vector" ? anim >= 0 : i <= anim;
        var active = mode === "loop" && i === anim;
        return "<tr style='background:" + (active ? "#fef3c7" : "transparent") + "'><td>" + i + "</td><td>" + r[0] + "</td><td>" + r[1] + "</td><td>" + r[2] + "</td><td>" + r[3] + "</td><td style='font-weight:700;color:var(--accent)'>" + (shown ? e[1](r) : "") + "</td></tr>";
      }).join("");
      table.innerHTML = "<table><thead>" + head + "</thead><tbody>" + body + "</tbody></table>";
      note.textContent = e[2];
      var sums = {};
      rows.forEach(function (r) { sums[r[0]] = (sums[r[0]] || 0) + r[1]; });
      groupBox.innerHTML = "<div style='font-weight:600;margin-bottom:6px'>And a group-by: <code>df.groupby('type')['amount'].agg(['count', 'sum'])</code></div><table><thead><tr><th>type</th><th>count</th><th>sum</th></tr></thead><tbody>" +
        Object.keys(sums).sort().map(function (t) { return "<tr><td>" + t + "</td><td>" + rows.filter(function (r) { return r[0] === t; }).length + "</td><td>" + Sim.fmt(sums[t], 2) + "</td></tr>"; }).join("") + "</tbody></table>";
    }
    function run() {
      clearInterval(timer);
      if (mode === "vector") { anim = 0; render(); return; }
      anim = -1; render();
      timer = setInterval(function () { anim++; render(); if (anim >= rows.length - 1) clearInterval(timer); }, 350);
    }
    var opts = Object.keys(exprs).map(function (k) { return [k, exprs[k][0]]; });
    body.appendChild(Sim.h("div", { class: "sim-controls" }, [
      Sim.select("Expression", opts, key, function (v) { key = v; anim = -1; render(); }),
      Sim.select("Mode", [["vector", "vectorised (NumPy)"], ["loop", "Python loop"]], mode, function (v) { mode = v; anim = -1; render(); }),
      Sim.button("Run", run, true)
    ]));
    body.appendChild(code);
    body.appendChild(table);
    body.appendChild(note);
    body.appendChild(groupBox);
    anim = 0; render();
  }
});
