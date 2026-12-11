/* A CI run: pick the event and inject failures; jobs and steps run with needs, matrix fan-out, conditional push and the precision gate. */
Sim.register("ci", {
  title: "A run of ci.yml",
  intro: "Choose what triggered the workflow and what might go wrong, then run it. Jobs start when the jobs they need have passed; the image matrix fans out into five parallel builds; pushing to GHCR and registering a model depend on the event.",
  mount: function (body) {
    var S = Sim.s;
    var svg = Sim.svg(860, 360);
    var log = Sim.log();
    var event = "push", failTest = false, lowPrec = false, regBox = true, t = -1, plan = null;
    function mk() {
      var isMain = event === "push", run = {};
      run.test = { steps: ["checkout", "setup-python (pip cache)", "pip install -e .[...]", "ruff check", "pytest -q", "kustomize + compose config"], fail: failTest ? 4 : -1, start: 0, dur: 6 };
      var imgs = ["serving", "training", "producer", "spark", "mlflow"];
      run.images = imgs.map(function (n, i) { return { name: "fraud-" + n, start: 6, dur: 4 + i * 0.6 + (n === "spark" ? 2 : 0), push: isMain }; });
      var regRuns = event === "push" || (event === "dispatch" && regBox);
      run.reg = { runs: regRuns, start: 6, dur: 7, fail: lowPrec, steps: ["checkout", "pip install -e .[training]", "train --min-precision 0.3", "upload-artifact"] };
      return run;
    }
    function start() { plan = mk(); t = 0; log.clear(); log.add("workflow CI triggered by " + { push: "push to main", pr: "pull_request", dispatch: "workflow_dispatch (register_model=" + regBox + ")" }[event]); }
    function stateOf(st, dur, failAt, nsteps) {
      if (t < st) return { s: "queued", k: -1 };
      var prog = (t - st) / dur, k = Math.min(nsteps - 1, Math.floor(prog * nsteps));
      if (failAt >= 0 && k >= failAt) return { s: "failed", k: failAt };
      if (prog >= 1) return { s: "passed", k: nsteps };
      return { s: "running", k: k };
    }
    var COL = { queued: "#e2e8f0", running: "#fde68a", passed: "#bbf7d0", failed: "#fecdd3", skipped: "#f1f5f9" };
    var TXT = { queued: "#64748b", running: "#92400e", passed: "#166534", failed: "#9f1239", skipped: "#94a3b8" };
    var logged = {};
    function note(k, msg, cls) { if (!logged[k]) { logged[k] = 1; log.add(msg, cls); } }
    function draw() {
      while (svg.firstChild) svg.removeChild(svg.firstChild);
      if (!plan) { S("text", { x: 430, y: 180, "text-anchor": "middle", "font-size": 15, fill: "#64748b", text: "Choose an event and press “Run workflow”" }, svg); return; }
      var tj = stateOf(plan.test.start, plan.test.dur, plan.test.fail, plan.test.steps.length);
      function box(x, y, w, h, title, st, lines) {
        S("rect", { x: x, y: y, width: w, height: h, rx: 12, fill: COL[st], stroke: "#cbd5e1" }, svg);
        S("text", { x: x + 14, y: y + 22, "font-size": 13, "font-weight": 700, fill: TXT[st], text: title + "  ·  " + st }, svg);
        (lines || []).forEach(function (l, i) { S("text", { x: x + 14, y: y + 42 + i * 16, "font-size": 11, fill: l[1] || "#334155", text: l[0] }, svg); });
      }
      box(20, 20, 250, 140, "test", tj.s, plan.test.steps.map(function (s, i) {
        var mark = i < tj.k ? "✓ " : i === tj.k && tj.s === "running" ? "▸ " : i === tj.k && tj.s === "failed" ? "✗ " : "  ";
        return [mark + s, i === tj.k && tj.s === "failed" ? "#be123c" : "#334155"];
      }));
      S("path", { d: "M270 90 L320 90", stroke: "#94a3b8", "stroke-width": 2 }, svg);
      S("path", { d: "M270 130 C420 260 560 200 600 140", stroke: "#94a3b8", "stroke-width": 2, fill: "none" }, svg);
      var testOk = tj.s === "passed", testFailed = tj.s === "failed";
      plan.images.forEach(function (im, i) {
        var st = testFailed ? "skipped" : !testOk ? "queued" : stateOf(im.start, im.dur, -1, 3).s;
        var y = 20 + i * 44;
        S("rect", { x: 330, y: y, width: 250, height: 36, rx: 10, fill: COL[st], stroke: "#cbd5e1" }, svg);
        S("text", { x: 344, y: y + 15, "font-size": 12, "font-weight": 700, fill: TXT[st], text: im.name }, svg);
        S("text", { x: 344, y: y + 29, "font-size": 10, fill: TXT[st], text: st === "passed" ? (im.push ? "built, pushed :sha and :latest" : "built (no push on this event)") : st }, svg);
        if (st === "passed") note("img" + i, "images (" + im.name + "): " + (im.push ? "pushed to ghcr.io" : "build OK, not pushed"));
      });
      var r = plan.reg, rs;
      if (!r.runs) rs = "skipped"; else if (testFailed) rs = "skipped"; else if (!testOk) rs = "queued"; else rs = stateOf(r.start, r.dur, r.fail ? 2 : -1, r.steps.length).s;
      var rk = r.runs && testOk ? stateOf(r.start, r.dur, r.fail ? 2 : -1, r.steps.length).k : -1;
      box(600, 20, 240, 150, "register-model", rs, !r.runs ? [["job if: condition is false"], ["(only on push to main or"], [" manual run with the box ticked)"]] : r.steps.map(function (s, i) {
        var mark = i < rk ? "✓ " : i === rk && rs === "running" ? "▸ " : i === rk && rs === "failed" ? "✗ " : "  ";
        return [mark + s, i === rk && rs === "failed" ? "#be123c" : "#334155"];
      }));
      if (tj.s === "failed") note("tf", "test: pytest failed → images and register-model skipped", "err");
      if (testOk) note("tp", "test: passed");
      if (rs === "failed") note("rf", "register-model: precision@80% recall 0.21 < required 0.3 → SystemExit(1)", "err");
      if (rs === "passed") note("rp", "register-model: registered fraud-lgbm vN @challenger; artifact model-<sha> uploaded");
      var imgsDone = plan.images.every(function (im) { return testOk && t >= im.start + im.dur; });
      var overall = testFailed || rs === "failed" ? "failed" : testOk && imgsDone && (rs === "passed" || rs === "skipped") ? "passed" : "running";
      S("rect", { x: 600, y: 196, width: 240, height: 60, rx: 12, fill: COL[overall], stroke: "#cbd5e1" }, svg);
      S("text", { x: 720, y: 232, "text-anchor": "middle", "font-size": 15, "font-weight": 800, fill: TXT[overall], text: "Run " + overall }, svg);
      S("text", { x: 430, y: 300, "text-anchor": "middle", "font-size": 12, fill: "#334155", text: "test runs first; images (matrix of 5) and register-model both need it and run in parallel" }, svg);
      S("text", { x: 430, y: 322, "text-anchor": "middle", "font-size": 11, fill: "#64748b", text: "durations are scaled: real runs take minutes" }, svg);
    }
    body.appendChild(Sim.h("div", { class: "sim-controls" }, [
      Sim.select("Event", [["push", "push to main"], ["pr", "pull request"], ["dispatch", "manual (workflow_dispatch)"]], event, function (v) { event = v; }),
      (function () { var b = Sim.button("register_model box: ticked", function () { regBox = !regBox; b.textContent = "register_model box: " + (regBox ? "ticked" : "unticked"); }); return b; })(),
      (function () { var b = Sim.button("Break a test: no", function () { failTest = !failTest; b.textContent = "Break a test: " + (failTest ? "yes" : "no"); }); return b; })(),
      (function () { var b = Sim.button("Bad model: no", function () { lowPrec = !lowPrec; b.textContent = "Bad model: " + (lowPrec ? "yes" : "no"); }); return b; })(),
      Sim.button("Run workflow", function () { logged = {}; start(); }, true)
    ]));
    body.appendChild(svg);
    body.appendChild(log);
    start();
    Sim.loop(body, function (dt) { if (plan && t < 20) { t += dt * 1.5; draw(); } });
  }
});
