/* Docker build cache: change a file, rebuild, and see which layers are reused and which rebuild, for the project's ordering and an improved ordering. */
Sim.register("layers", {
  title: "Docker layers and the build cache",
  intro: "Each Dockerfile instruction is a layer. On rebuild, Docker reuses cached layers until the first one whose inputs changed; from there on, everything rebuilds. Pick what you changed, press Build, and compare the project's order with a cache-friendly one.",
  mount: function (body) {
    var S = Sim.s;
    var svg = Sim.svg(860, 340);
    var stats = Sim.stats([["time", "Build time"], ["cached", "Layers from cache"], ["rebuilt", "Layers rebuilt"], ["total", "Builds so far"]]);
    var LAYOUTS = {
      project: [
        { cmd: "FROM python:3.12-slim", dep: "base", s: 8 },
        { cmd: "ENV / ARG", dep: "dockerfile", s: 0.1 },
        { cmd: "RUN apt-get install libgomp1", dep: "dockerfile", s: 12 },
        { cmd: "COPY pyproject.toml README.md", dep: "pyproject", s: 0.2 },
        { cmd: "COPY src ./src", dep: "src", s: 0.3 },
        { cmd: "RUN pip install \".[serving]\"", dep: "", s: 95 },
        { cmd: "RUN useradd app; USER app", dep: "", s: 1 }
      ],
      better: [
        { cmd: "FROM python:3.12-slim", dep: "base", s: 8 },
        { cmd: "ENV / ARG", dep: "dockerfile", s: 0.1 },
        { cmd: "RUN apt-get install libgomp1", dep: "dockerfile", s: 12 },
        { cmd: "COPY pyproject.toml README.md", dep: "pyproject", s: 0.2 },
        { cmd: "RUN pip install deps only", dep: "", s: 95 },
        { cmd: "COPY src ./src", dep: "src", s: 0.3 },
        { cmd: "RUN pip install --no-deps .", dep: "", s: 3 },
        { cmd: "RUN useradd app; USER app", dep: "", s: 1 }
      ]
    };
    var layout = "project", change = "src", built = false, builds = 0, anim = 1, result = [];
    function build() {
      var L = LAYOUTS[layout], broken = !built;
      result = L.map(function (l) {
        if (!broken && l.dep && (l.dep === change || (change === "base" && l.dep === "base"))) broken = true;
        return { l: l, cached: !broken };
      });
      built = true; builds++; anim = 0;
      var t = 0, c = 0;
      result.forEach(function (r) { if (r.cached) c++; else t += r.l.s; });
      stats.set("time", t.toFixed(0) + " s"); stats.set("cached", c); stats.set("rebuilt", result.length - c); stats.set("total", builds);
    }
    function draw() {
      while (svg.firstChild) svg.removeChild(svg.firstChild);
      var L = result.length ? result : LAYOUTS[layout].map(function (l) { return { l: l, cached: null }; });
      var n = L.length, h = 34, gap = 6, y0 = 320 - n * (h + gap);
      S("text", { x: 40, y: Math.max(20, y0 - 14), "font-size": 13, "font-weight": 700, fill: "#334155", text: "Image layers (bottom = first instruction)" }, svg);
      L.slice().reverse().forEach(function (r, k) {
        var i = n - 1 - k, y = y0 + k * (h + gap), shown = anim * n > i;
        var fill = r.cached === null || !shown ? "#e2e8f0" : r.cached ? "#ccfbf1" : "#fee2e2";
        var stroke = r.cached === null || !shown ? "#cbd5e1" : r.cached ? "#14b8a6" : "#f43f5e";
        S("rect", { x: 40, y: y, width: 460, height: h, rx: 8, fill: fill, stroke: stroke }, svg);
        S("text", { x: 56, y: y + 22, "font-size": 13, "font-family": "JetBrains Mono, monospace", fill: "#0f172a", text: r.l.cmd }, svg);
        if (shown && r.cached !== null) S("text", { x: 486, y: y + 22, "text-anchor": "end", "font-size": 12, "font-weight": 700, fill: r.cached ? "#0f766e" : "#be123c", text: r.cached ? "CACHED" : "rebuilt " + r.l.s + " s" }, svg);
      });
      S("text", { x: 540, y: 60, "font-size": 13, "font-weight": 700, fill: "#334155", text: "What changed since the last build?" }, svg);
      var names = { src: "one line in src/fraud/serving/app.py", pyproject: "a dependency version in pyproject.toml", dockerfile: "an ENV line in the Dockerfile", base: "a new python:3.12-slim was pulled" };
      S("text", { x: 540, y: 86, "font-size": 12, fill: "#475569", text: names[change] }, svg);
      var msg = !built ? "First build: nothing is cached yet." : layout === "project" && change === "src" ? "A one-line code change reinstalled every dependency." : layout === "better" && change === "src" ? "Only the last steps reran: dependencies came from cache." : change === "pyproject" ? "Dependencies changed, so reinstalling them is unavoidable." : "An early layer changed, so everything after it rebuilt.";
      var words = msg.split(" "), line = "", ly = 130;
      words.forEach(function (w) { if ((line + w).length > 36) { S("text", { x: 540, y: ly, "font-size": 14, "font-weight": 700, fill: "#334155", text: line }, svg); line = ""; ly += 20; } line += w + " "; });
      S("text", { x: 540, y: ly, "font-size": 14, "font-weight": 700, fill: "#334155", text: line }, svg);
      S("rect", { x: 540, y: 250, width: 14, height: 14, rx: 3, fill: "#ccfbf1", stroke: "#14b8a6" }, svg); S("text", { x: 560, y: 262, "font-size": 11, fill: "#475569", text: "reused from cache" }, svg);
      S("rect", { x: 540, y: 274, width: 14, height: 14, rx: 3, fill: "#fee2e2", stroke: "#f43f5e" }, svg); S("text", { x: 560, y: 286, "font-size": 11, fill: "#475569", text: "rebuilt (times are illustrative)" }, svg);
    }
    body.appendChild(Sim.h("div", { class: "sim-controls" }, [
      Sim.select("Dockerfile order", [["project", "project (COPY src before pip install)"], ["better", "cache-friendly"]], layout, function (v) { layout = v; built = false; result = []; anim = 1; draw(); }),
      Sim.select("Change", [["src", "Python source"], ["pyproject", "pyproject.toml"], ["dockerfile", "Dockerfile ENV"], ["base", "base image"]], change, function (v) { change = v; draw(); }),
      Sim.button("Build", function () { build(); }, true)
    ]));
    body.appendChild(svg);
    body.appendChild(stats);
    body.appendChild(Sim.h("p", { class: "sim-note", text: "Build once (nothing cached), then change the Python source and build again. Switch to the cache-friendly order and repeat: the same change now costs seconds instead of minutes." }));
    build(); anim = 1; draw();
    Sim.loop(body, function (dt) { if (anim < 1) { anim = Math.min(1, anim + dt * 2); draw(); } });
  }
});
