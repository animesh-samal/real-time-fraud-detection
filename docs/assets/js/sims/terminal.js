/* A pretend Bash shell over a slice of the repository. Supports the commands taught in Chapter 2. */
Sim.register("terminal", {
  title: "A safe terminal with this repository inside",
  intro: "Type a command and press Enter. Up and Down arrows recall history. Nothing here touches your real computer.",
  mount: function (body) {
    var files = {
      "/repo/README.md": "# Real-Time Fraud Detection Platform\n\nEvent-driven fraud scoring for card transactions.",
      "/repo/pyproject.toml": "[project]\nname = \"fraud\"\nversion = \"1.0.0\"\nrequires-python = \">=3.11\"\ndependencies = [\"numpy>=2.0\", \"pandas>=2.2\", \"pyarrow>=17\"]",
      "/repo/docker-compose.yml": "services:\n  redpanda:\n    image: redpandadata/redpanda:v25.2.4\n  redis:\n    image: redis:7.4-alpine\n  scoring:\n    image: fraud-serving:dev\n    ports: [\"8000:8000\"]\n  grafana:\n    image: grafana/grafana:12.1.0\n    ports: [\"3000:3000\"]",
      "/repo/src/fraud/features.py": "WINDOWS = (\n    Window(\"1h\", 3600, 60, \"m\"),\n    Window(\"24h\", 86400, 3600, \"h\"),\n)\n\ndef redis_key(role, account, granularity):\n    return f\"f:{role}:{account}:{granularity}\"\n\ndef bucket_range(ts, window):\n    b = window.bucket_seconds\n    hi = math.floor(ts / b) - 1\n    lo = math.ceil((ts - window.seconds) / b)\n    return range(lo, hi + 1)",
      "/repo/src/fraud/producer.py": "KAFKA_BOOTSTRAP = os.getenv(\"KAFKA_BOOTSTRAP\", \"localhost:19092\")\nRATE = float(os.getenv(\"RATE\", \"500\"))\nproducer.produce(topic, key=rec[\"name_orig\"], value=json.dumps(rec))",
      "/repo/src/fraud/paysim.py": "BASE_TS = 1_735_689_600  # 2025-01-01T00:00:00Z\nTYPE_P = {\"CASH_OUT\": 0.352, \"PAYMENT\": 0.338, \"CASH_IN\": 0.22, \"TRANSFER\": 0.0838, \"DEBIT\": 0.0062}",
      "/repo/src/fraud/serving/app.py": "@app.post(\"/score\", response_model=ScoreResponse)\nasync def score(tx: Transaction, request: Request, background: BackgroundTasks):\n    ...\n\n@app.get(\"/healthz\")\nasync def healthz():\n    return {\"status\": \"ok\"}",
      "/repo/scripts/kind-up.sh": "#!/usr/bin/env bash\nset -euo pipefail\ncd \"$(dirname \"$0\")/..\"\nCLUSTER=fraud",
      "/repo/k8s/scoring.yaml": "kind: Deployment\nmetadata:\n  name: scoring\nspec:\n  replicas: 2",
      "/repo/k8s/redis.yaml": "kind: Deployment\nmetadata:\n  name: redis",
      "/repo/.gitignore": "__pycache__/\n*.parquet\nartifacts/\nmlruns/"
    };
    var env = { HOME: "/repo", USER: "learner", KAFKA_BOOTSTRAP: "redpanda:9092", REDIS_URL: "redis://redis:6379/0", MLFLOW_TRACKING_URI: "http://mlflow:5000", MODEL_NAME: "fraud-lgbm", PATH: "/usr/local/bin:/usr/bin:/bin" };
    var cwd = "/repo", last = 0, history = [], hIdx = 0;

    function norm(p) {
      if (!p || p === "~") return "/repo";
      if (p.indexOf("~/") === 0) p = "/repo/" + p.slice(2);
      var abs = p[0] === "/" ? p : cwd + "/" + p;
      var out = [];
      abs.split("/").forEach(function (seg) {
        if (!seg || seg === ".") return;
        if (seg === "..") out.pop(); else out.push(seg);
      });
      return "/" + out.join("/");
    }
    function isDir(p) { return Object.keys(files).some(function (f) { return f.indexOf(p === "/" ? "/" : p + "/") === 0; }); }
    function list(p) {
      var seen = {};
      Object.keys(files).forEach(function (f) {
        if (f.indexOf(p + "/") === 0) {
          var rest = f.slice(p.length + 1), name = rest.split("/")[0];
          seen[name] = rest.indexOf("/") > 0 ? name + "/" : name;
        }
      });
      return Object.keys(seen).sort().map(function (k) { return seen[k]; });
    }
    function expand(s) { return s.replace(/\$\?/g, String(last)).replace(/\$(\w+)/g, function (_, n) { return env[n] || ""; }); }
    function run(line) {
      var parts = line.split("|").map(function (s) { return s.trim(); });
      var input = null, out = "";
      for (var i = 0; i < parts.length; i++) {
        var r = one(parts[i], input);
        out = r.out; last = r.code;
        if (r.code !== 0 && i < parts.length - 1) break;
        input = out;
      }
      return out;
    }
    function one(cmdline, input) {
      var args = cmdline.match(/"[^"]*"|'[^']*'|\S+/g) || [];
      args = args.map(function (a) { return /^'.*'$/.test(a) ? a.slice(1, -1) : expand(a.replace(/^"|"$/g, "")); });
      var cmd = args.shift();
      var ok = function (o) { return { out: o, code: 0 }; };
      var fail = function (o, c) { return { out: o, code: c || 1 }; };
      switch (cmd) {
        case undefined: return ok("");
        case "help": return ok("Commands: pwd ls cd cat head grep wc echo env export clear whoami date python3 curl\nPipes work: cat features.py | grep Window | wc -l");
        case "pwd": return ok(cwd);
        case "whoami": return ok(env.USER);
        case "date": return ok(new Date().toString());
        case "clear": screen.innerHTML = ""; return ok("");
        case "ls": {
          var target = norm(args.filter(function (a) { return a[0] !== "-"; })[0] || ".");
          if (files[target]) return ok(target.split("/").pop());
          if (!isDir(target)) return fail("ls: cannot access '" + (args[0] || target) + "': No such file or directory", 2);
          return ok(list(target).join("   "));
        }
        case "cd": {
          var d = norm(args[0] || "~");
          if (!isDir(d)) return fail("cd: " + args[0] + ": No such directory");
          cwd = d; return ok("");
        }
        case "cat": case "head": {
          if (!args.length && input != null) return ok(input);
          var n = 10, rest = args.filter(function (a) { if (/^-\d+$/.test(a)) { n = Number(a.slice(1)); return false; } return true; });
          var f = norm(rest[0]);
          if (!files[f]) return fail(cmd + ": " + rest[0] + ": No such file or directory");
          var text = files[f];
          return ok(cmd === "head" ? text.split("\n").slice(0, n).join("\n") : text);
        }
        case "grep": {
          var flags = args.filter(function (a) { return a[0] === "-"; }).join("");
          var plain = args.filter(function (a) { return a[0] !== "-"; });
          var pat = plain[0];
          if (!pat) return fail("usage: grep [-n] [-i] PATTERN [FILE]", 2);
          var src = plain[1] ? files[norm(plain[1])] : input;
          if (src == null) return fail("grep: " + plain[1] + ": No such file or directory", 2);
          var re = new RegExp(pat.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags.indexOf("i") >= 0 ? "i" : "");
          var hits = src.split("\n").map(function (l, i) { return [i + 1, l]; }).filter(function (x) { return re.test(x[1]); });
          return hits.length ? ok(hits.map(function (x) { return (flags.indexOf("n") >= 0 ? x[0] + ":" : "") + x[1]; }).join("\n")) : fail("", 1);
        }
        case "wc": {
          var t = args.filter(function (a) { return a[0] !== "-"; })[0];
          var s = t ? files[norm(t)] : input;
          if (s == null) return fail("wc: " + t + ": No such file");
          return ok(String(s ? s.split("\n").length : 0));
        }
        case "echo": return ok(args.join(" "));
        case "env": return ok(Object.keys(env).sort().map(function (k) { return k + "=" + env[k]; }).join("\n"));
        case "export": {
          var m = (args[0] || "").match(/^(\w+)=(.*)$/);
          if (!m) return fail("export: usage NAME=value");
          env[m[1]] = m[2]; return ok("");
        }
        case "python3": return ok("Python 3.12 (pretend). Try this for real on your laptop: python3 -c 'import os; print(os.getenv(\"RATE\", \"500\"))'");
        case "curl": {
          var url = args.filter(function (a) { return a[0] !== "-"; })[0] || "";
          if (/8000\/healthz/.test(url)) return ok('{"status":"ok"}');
          if (/8000\/readyz/.test(url)) return ok('{"status":"ready"}');
          if (/8000\/models/.test(url)) return ok('{"champion":{"version":"1","threshold":0.41},"challenger":{"version":"2","threshold":0.38}}');
          return fail("curl: (7) Failed to connect to " + url + " (only localhost:8000/healthz, /readyz and /models are simulated)", 7);
        }
        default: return fail(cmd + ": command not found", 127);
      }
    }
    var screen = Sim.h("div", { class: "sim-log" });
    screen.style.height = "300px";
    screen.style.fontSize = "13px";
    var promptEl = Sim.h("span", { class: "ok" });
    var input = Sim.h("input", { type: "text", spellcheck: "false", autocomplete: "off", "aria-label": "terminal input" });
    input.style.cssText = "flex:1;background:transparent;border:0;outline:0;color:#e2e8f0;font:inherit";
    var row = Sim.h("div", {}, [promptEl, input]);
    row.style.cssText = "display:flex;gap:8px;font-family:var(--mono);font-size:13px;background:#0f172a;color:#e2e8f0;padding:8px 12px;border-radius:0 0 10px 10px;margin-top:-4px";
    function prompt() { promptEl.textContent = "learner@lab:" + cwd.replace("/repo", "~") + "$"; }
    function print(text, cls) {
      if (!text) return;
      text.split("\n").forEach(function (l) { var d = Sim.h("div", { class: cls || "" }); d.textContent = l; screen.appendChild(d); });
      screen.scrollTop = screen.scrollHeight;
    }
    input.addEventListener("keydown", function (e) {
      if (e.key === "Enter") {
        var line = input.value;
        print(promptEl.textContent + " " + line, "hi");
        if (line.trim()) { history.push(line); hIdx = history.length; }
        var out = run(line.trim());
        print(out, last === 0 ? "" : "bad");
        input.value = "";
        prompt();
      } else if (e.key === "ArrowUp") { if (hIdx > 0) { hIdx--; input.value = history[hIdx]; } e.preventDefault(); }
      else if (e.key === "ArrowDown") { if (hIdx < history.length) { hIdx++; input.value = history[hIdx] || ""; } e.preventDefault(); }
    });
    screen.addEventListener("click", function () { input.focus(); });
    var chips = Sim.h("div", { class: "sim-controls" });
    ["ls", "cd src/fraud", "cat features.py", "grep -n Window features.py", "cat features.py | grep def | wc -l", "echo $KAFKA_BOOTSTRAP", "curl localhost:8000/healthz", "cd ../..", "echo $?"].forEach(function (c) {
      chips.appendChild(Sim.button(c, function () { input.value = c; input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" })); }));
    });
    body.appendChild(chips);
    body.appendChild(screen);
    body.appendChild(row);
    print("Welcome. This pretend shell holds a slice of the fraud platform repository. Type help.", "dim");
    prompt();
  }
});
