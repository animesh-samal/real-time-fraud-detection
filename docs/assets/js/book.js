/* Field Guide runtime: navigation, reading progress, and the simulation toolkit. No dependencies. */
(function () {
  "use strict";
  var root = document.documentElement;
  var store = {
    get: function (k, d) { try { var v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  };

  /* ---------------------------------------------------------------- simulation toolkit */
  var registry = {};
  var Sim = {
    register: function (name, def) { registry[name] = def; },
    h: function (tag, attrs, kids) {
      var el = document.createElement(tag);
      for (var k in attrs || {}) {
        if (k === "text") el.textContent = attrs[k];
        else if (k === "html") el.innerHTML = attrs[k];
        else if (k.slice(0, 2) === "on") el.addEventListener(k.slice(2), attrs[k]);
        else el.setAttribute(k, attrs[k]);
      }
      (kids || []).forEach(function (c) { if (c != null) el.appendChild(typeof c === "string" ? document.createTextNode(c) : c); });
      return el;
    },
    s: function (tag, attrs, parent) {
      var el = document.createElementNS("http://www.w3.org/2000/svg", tag);
      for (var k in attrs || {}) {
        if (k === "text") el.textContent = attrs[k]; else el.setAttribute(k, attrs[k]);
      }
      if (parent) parent.appendChild(el);
      return el;
    },
    svg: function (w, h) {
      var el = Sim.s("svg", { viewBox: "0 0 " + w + " " + h, class: "sim-stage", role: "img" });
      el.style.aspectRatio = w + " / " + h;
      return el;
    },
    button: function (label, onclick, primary) {
      return Sim.h("button", { class: "sim-btn" + (primary ? " primary" : ""), type: "button", onclick: onclick, text: label });
    },
    slider: function (label, min, max, step, value, oninput, fmt) {
      var out = Sim.h("b", { text: fmt ? fmt(value) : String(value) });
      var input = Sim.h("input", { type: "range", min: min, max: max, step: step, value: value });
      input.addEventListener("input", function () {
        var v = Number(input.value);
        out.textContent = fmt ? fmt(v) : String(v);
        oninput(v);
      });
      var lab = Sim.h("label", {}, [label + " ", input, out]);
      lab.input = input;
      return lab;
    },
    select: function (label, options, value, onchange) {
      var sel = Sim.h("select", {});
      options.forEach(function (o) {
        var opt = Sim.h("option", { value: o[0], text: o[1] });
        if (o[0] === value) opt.selected = true;
        sel.appendChild(opt);
      });
      sel.addEventListener("change", function () { onchange(sel.value); });
      return Sim.h("label", {}, [label + " ", sel]);
    },
    stats: function (items) {
      var box = Sim.h("div", { class: "sim-stats" });
      var refs = {};
      items.forEach(function (it) {
        var b = Sim.h("b", { text: it[2] || "0" });
        refs[it[0]] = b;
        box.appendChild(Sim.h("div", { class: "stat" }, [b, Sim.h("span", { text: it[1] })]));
      });
      box.set = function (k, v) { if (refs[k]) refs[k].textContent = v; };
      return box;
    },
    log: function () {
      var el = Sim.h("div", { class: "sim-log" });
      el.add = function (msg, cls) {
        var line = Sim.h("div", { class: cls || "" });
        line.textContent = msg;
        el.appendChild(line);
        while (el.childNodes.length > 80) el.removeChild(el.firstChild);
        el.scrollTop = el.scrollHeight;
      };
      el.clear = function () { el.innerHTML = ""; };
      return el;
    },
    /* requestAnimationFrame loop that only runs while the simulation is on screen. */
    loop: function (host, tick) {
      var visible = false, last = 0, running = true;
      function frame(t) {
        if (visible && running) {
          var dt = last ? Math.min(0.05, (t - last) / 1000) : 0;
          tick(dt);
        }
        last = t;
        requestAnimationFrame(frame);
      }
      if ("IntersectionObserver" in window) {
        new IntersectionObserver(function (es) { visible = es[0].isIntersecting; last = 0; }).observe(host);
      } else visible = true;
      requestAnimationFrame(frame);
      return { pause: function () { running = false; }, play: function () { running = true; }, get running() { return running; } };
    },
    rng: function (seed) {
      var s = seed >>> 0 || 1;
      return function () { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) % 1e9) / 1e9; };
    },
    colors: ["#4f46e5", "#0d9488", "#d97706", "#e11d48", "#0284c7", "#7c3aed", "#059669", "#db2777"],
    fmt: function (n, d) { return Number(n).toLocaleString(undefined, { maximumFractionDigits: d == null ? 0 : d, minimumFractionDigits: d == null ? 0 : d }); },
    isPrint: document.body && document.body.classList.contains("print")
  };
  window.Sim = Sim;

  function mountSims() {
    document.querySelectorAll("figure.sim").forEach(function (fig) {
      var name = fig.getAttribute("data-sim");
      var def = registry[name];
      var mount = fig.querySelector(".sim-mount");
      if (!def) { mount.textContent = "Simulation '" + name + "' is not available."; return; }
      var head = Sim.h("div", { class: "sim-head" }, [Sim.h("span", { class: "sim-tag", text: "Simulation" }), Sim.h("span", { class: "sim-title", text: def.title })]);
      var body = Sim.h("div", { class: "sim-body" });
      if (def.intro) body.appendChild(Sim.h("p", { class: "sim-intro", html: def.intro }));
      mount.appendChild(head);
      mount.appendChild(body);
      try { def.mount(body, fig); } catch (e) { body.appendChild(Sim.h("pre", { text: String(e && e.stack || e) })); }
    });
  }

  /* ---------------------------------------------------------------- page chrome */
  function setupChrome() {
    var themeBtn = document.getElementById("theme-btn");
    if (themeBtn) themeBtn.addEventListener("click", function () {
      var dark = root.dataset.theme === "dark";
      if (dark) delete root.dataset.theme; else root.dataset.theme = "dark";
      try { localStorage.setItem("theme", dark ? "light" : "dark"); } catch (e) {}
    });
    var menuBtn = document.getElementById("menu-btn");
    if (menuBtn) menuBtn.addEventListener("click", function () { document.body.classList.toggle("menu-open"); });

    var readbar = document.getElementById("readbar");
    var links = Array.prototype.slice.call(document.querySelectorAll(".otp a"));
    var heads = links.map(function (a) { return document.getElementById(a.getAttribute("href").slice(1)); });
    function onScroll() {
      var h = document.documentElement;
      var max = h.scrollHeight - h.clientHeight;
      if (readbar) readbar.style.width = (max > 0 ? (h.scrollTop / max) * 100 : 0) + "%";
      var current = -1;
      heads.forEach(function (el, i) { if (el && el.getBoundingClientRect().top < 120) current = i; });
      links.forEach(function (a, i) { a.classList.toggle("active", i === current); });
    }
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();

    var done = store.get("done", {});
    function paint() {
      var all = document.querySelectorAll(".sidebar a[data-slug]");
      var n = 0;
      document.querySelectorAll("a[data-slug]").forEach(function (a) {
        a.classList.toggle("read", !!done[a.getAttribute("data-slug")]);
      });
      all.forEach(function (a) { if (done[a.getAttribute("data-slug")]) n++; });
      var fill = document.getElementById("ps-fill"), text = document.getElementById("ps-text");
      if (fill) fill.style.width = (all.length ? (n / all.length) * 100 : 0) + "%";
      if (text) text.textContent = n + " of " + all.length + " chapters read";
      var btn = document.getElementById("done-btn");
      if (btn) {
        var is = !!done[btn.getAttribute("data-slug")];
        btn.classList.toggle("is-done", is);
        btn.querySelector("span").textContent = is ? "Read. Nice work!" : "Mark chapter as read";
      }
    }
    var btn = document.getElementById("done-btn");
    if (btn) btn.addEventListener("click", function () {
      var slug = btn.getAttribute("data-slug");
      if (done[slug]) delete done[slug]; else done[slug] = Date.now();
      store.set("done", done);
      paint();
    });
    paint();
    var cur = document.querySelector(".sidebar li.current");
    var sb = document.getElementById("sidebar");
    if (cur && sb) sb.scrollTop = cur.offsetTop - sb.clientHeight / 2;
  }

  document.addEventListener("DOMContentLoaded", function () {
    Sim.isPrint = document.body.classList.contains("print");
    setupChrome();
    mountSims();
  });
})();
