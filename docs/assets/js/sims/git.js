/* Git as a graph: commits are snapshots with parents, branches are movable labels, HEAD is where you are. */
Sim.register("git", {
  title: "Commits, branches and merges",
  intro: "Commit on main, create a branch, commit on it, switch back, commit again, then merge. Labels move; commits never change.",
  mount: function (body) {
    var S = Sim.s;
    var commits, branches, lanes, head, n, nb;
    var msgs = ["Add producer", "Add Spark job", "Tune window", "Add Redis sink", "Add API", "Fix threshold", "Add shadow model", "Add dashboard", "Add CI", "Raise rate", "Add tests", "Refactor features"];
    function reset() {
      commits = [{ id: "c0", parents: [], lane: 0, msg: "Initial scaffold", x: 0 }];
      branches = { main: "c0" }; lanes = { main: 0 }; head = "main"; n = 1; nb = 1;
      draw();
    }
    function hash(i) { return ((i * 2654435761) >>> 0).toString(16).slice(0, 7); }
    function commit() {
      var parent = branches[head];
      var c = { id: "c" + n, parents: [parent], lane: lanes[head], msg: msgs[(n - 1) % msgs.length], x: n };
      n++; commits.push(c); branches[head] = c.id;
      log.add("[" + head + " " + hash(n) + "] " + c.msg, "ok");
      draw();
    }
    function branch() {
      var name = "feature-" + nb++;
      branches[name] = branches[head]; lanes[name] = Object.keys(lanes).length; head = name;
      log.add("git switch -c " + name + "   (new label at " + branches[name] + ", no files copied)", "hi");
      refreshSelects(); draw();
    }
    function switchTo(name) { head = name; log.add("git switch " + name, "hi"); draw(); }
    function isAncestor(a, b) { // is a reachable from b
      var stack = [b], seen = {};
      while (stack.length) { var x = stack.pop(); if (x === a) return true; if (seen[x]) continue; seen[x] = 1; var c = byId(x); stack.push.apply(stack, c.parents); }
      return false;
    }
    function byId(id) { return commits.filter(function (c) { return c.id === id; })[0]; }
    function merge(other) {
      if (other === head) { log.add("Already on " + other + "; pick another branch to merge in.", "bad"); return; }
      var a = branches[head], b = branches[other];
      if (isAncestor(b, a)) { log.add("Already up to date: " + head + " already contains " + other + ".", "dim"); return; }
      if (isAncestor(a, b)) { branches[head] = b; log.add("Fast-forward: " + head + " label simply moves to " + b + ".", "ok"); draw(); return; }
      var c = { id: "c" + n, parents: [a, b], lane: lanes[head], msg: "Merge " + other + " into " + head, x: n };
      n++; commits.push(c); branches[head] = c.id;
      log.add("Merge made by the 'ort' strategy: new commit with two parents.", "ok");
      draw();
    }
    var svg = Sim.svg(860, 240);
    function draw() {
      while (svg.firstChild) svg.removeChild(svg.firstChild);
      var maxX = Math.max(8, n);
      var dx = Math.min(70, 780 / maxX);
      function pos(c) { return [40 + c.x * dx, 50 + c.lane * 60]; }
      commits.forEach(function (c) {
        c.parents.forEach(function (pid) {
          var p = pos(byId(pid)), q = pos(c);
          S("path", { d: "M" + p[0] + " " + p[1] + " C" + (p[0] + dx / 2) + " " + p[1] + "," + (q[0] - dx / 2) + " " + q[1] + "," + q[0] + " " + q[1], stroke: "#94a3b8", "stroke-width": 3, fill: "none" }, svg);
        });
      });
      commits.forEach(function (c) {
        var p = pos(c), col = Sim.colors[c.lane % Sim.colors.length];
        S("circle", { cx: p[0], cy: p[1], r: c.parents.length > 1 ? 11 : 9, fill: c.parents.length > 1 ? "#fff" : col, stroke: col, "stroke-width": 3 }, svg);
        S("text", { x: p[0], y: p[1] + 26, "text-anchor": "middle", "font-size": 10, fill: "#64748b", "font-family": "JetBrains Mono, monospace", text: c.id }, svg);
      });
      var stack = {};
      Object.keys(branches).forEach(function (b) {
        var c = byId(branches[b]), p = pos(c);
        var k = c.id; stack[k] = (stack[k] || 0) + 1;
        var y = p[1] - 18 - stack[k] * 20;
        var isHead = b === head;
        var label = (isHead ? "HEAD → " : "") + b;
        var w = label.length * 7 + 14;
        S("rect", { x: p[0] - w / 2, y: y - 12, width: w, height: 18, rx: 9, fill: isHead ? "#111827" : Sim.colors[lanes[b] % Sim.colors.length] }, svg);
        S("text", { x: p[0], y: y + 1, "text-anchor": "middle", "font-size": 11, "font-weight": 700, fill: "#fff", text: label }, svg);
      });
      var vw = Math.max(860, 80 + maxX * dx), vh = 40 + Object.keys(lanes).length * 60 + 40;
      svg.setAttribute("viewBox", "0 -40 " + vw + " " + vh);
      svg.style.aspectRatio = vw + " / " + vh;
    }
    var switchSel = Sim.h("select", {}), mergeSel = Sim.h("select", {});
    function refreshSelects() {
      [switchSel, mergeSel].forEach(function (s) {
        s.innerHTML = "";
        Object.keys(branches).forEach(function (b) { s.appendChild(Sim.h("option", { value: b, text: b })); });
      });
    }
    var log = Sim.log();
    log.style.height = "90px";
    body.appendChild(Sim.h("div", { class: "sim-controls" }, [
      Sim.button("git commit", commit, true),
      Sim.button("git switch -c (new branch)", branch),
      Sim.h("label", {}, ["switch to ", switchSel, Sim.button("Go", function () { switchTo(switchSel.value); })]),
      Sim.h("label", {}, ["merge ", mergeSel, Sim.button("into HEAD", function () { merge(mergeSel.value); })]),
      Sim.button("Reset", function () { reset(); refreshSelects(); log.clear(); })
    ]));
    body.appendChild(svg);
    body.appendChild(log);
    reset(); refreshSelects();
    commit(); commit();
  }
});
