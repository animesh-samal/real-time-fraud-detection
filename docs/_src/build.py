"""Build the Fraud Platform Field Guide from Markdown sources.

Usage (from the repository root):
    pip install markdown pygments
    python docs/_src/build.py            # HTML only
    node docs/_src/make_pdf.mjs          # PDF, after the HTML build (needs Playwright)

Sources live in docs/_src/chapters/*.md. Each starts with a small front-matter block:

    ---
    title: Apache Kafka and Redpanda
    part: 2
    subtitle: The log that never forgets
    minutes: 45
    ---

Extensions on top of Markdown, all handled here before Markdown runs:

    :::try Title            callout block (types: try, watch, cert, python, analogy,
    ...                     warn, note, deep, key, lab). Body is Markdown.
    :::

    :::exercise Title       question, then a line with ???, then the answer
    ...
    ???
    ...
    :::

    :::figure Caption       raw HTML or SVG, not processed as Markdown
    <svg>...</svg>
    :::

    [[sim:kafka]]           interactive simulation (docs/assets/js/sims/kafka.js)
    [[video:ID|Title|Channel|Language|Length]]
    [[cert:Name|Issuer|URL|Why it fits]]
    [[flow:A|B|C]]          coloured left-to-right pipeline diagram

    ```python file=src/fraud/features.py
    ...                     code block with a file label
    ```
"""

from __future__ import annotations

import html
import re
from dataclasses import dataclass, field
from pathlib import Path

import markdown

ROOT = Path(__file__).resolve().parent.parent  # docs/
SRC = ROOT / "_src" / "chapters"
OUT = ROOT / "chapters"
BOOK_TITLE = "Real-Time Fraud Detection"
BOOK_SUBTITLE = "A field guide to streaming data, machine learning and production systems"
REPO_URL = "https://github.com/animesh-samal/real-time-fraud-detection"

PARTS = {
    0: ("Start here", "#4f46e5"),
    1: ("Foundations", "#4f46e5"),
    2: ("Data in motion", "#0d9488"),
    3: ("Machine learning", "#d97706"),
    4: ("Serving models", "#e11d48"),
    5: ("Shipping and operating", "#0284c7"),
    6: ("Beyond this book", "#7c3aed"),
}

CALLOUTS = {
    "try": ("Try it on the platform", "terminal"),
    "lab": ("Hands-on lab", "flask"),
    "watch": ("Watch", "play"),
    "cert": ("Certification path", "award"),
    "python": ("Python corner", "code"),
    "analogy": ("Think of it like this", "bulb"),
    "warn": ("Watch out", "alert"),
    "note": ("Note", "info"),
    "deep": ("Going deeper", "layers"),
    "key": ("Key idea", "key"),
}

ICONS = {
    "terminal": '<path d="M4 17l6-5-6-5M12 19h8"/>',
    "flask": '<path d="M9 3h6M10 3v6L4 19a1 1 0 001 2h14a1 1 0 001-2l-6-10V3"/><path d="M7 14h10"/>',
    "play": '<circle cx="12" cy="12" r="10"/><path d="M10 8l6 4-6 4z"/>',
    "award": '<circle cx="12" cy="8" r="6"/><path d="M8.2 13.4L7 22l5-3 5 3-1.2-8.6"/>',
    "code": '<path d="M16 18l6-6-6-6M8 6l-6 6 6 6"/>',
    "bulb": '<path d="M9 18h6M10 22h4M12 2a7 7 0 00-4 12.7V17h8v-2.3A7 7 0 0012 2z"/>',
    "alert": '<path d="M10.3 3.9L1.8 18a2 2 0 001.7 3h17a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0zM12 9v4M12 17h.01"/>',
    "info": '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
    "layers": '<path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5"/>',
    "key": '<circle cx="7.5" cy="15.5" r="5.5"/><path d="M21 2l-9.6 9.6M15.5 7.5l3 3L22 7l-3-3"/>',
    "check": '<path d="M20 6L9 17l-5-5"/>',
    "pencil": '<path d="M12 20h9M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z"/>',
}

FLOW_COLORS = ["#4f46e5", "#0d9488", "#d97706", "#e11d48", "#0284c7", "#7c3aed", "#059669", "#db2777"]


def icon(name: str, cls: str = "ico") -> str:
    return (
        f'<svg class="{cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" '
        f'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{ICONS[name]}</svg>'
    )


@dataclass
class Chapter:
    path: Path
    meta: dict
    body: str
    number: int = 0
    slug: str = ""
    html: str = ""
    toc: list = field(default_factory=list)

    @property
    def title(self) -> str:
        return self.meta["title"]

    @property
    def part(self) -> int:
        return int(self.meta.get("part", 1))

    @property
    def href(self) -> str:
        return f"{self.slug}.html"


# ------------------------------------------------------------------ markdown


class Stash:
    """Holds rendered HTML fragments so Markdown never touches them."""

    def __init__(self) -> None:
        self.items: list[str] = []

    def put(self, fragment: str) -> str:
        self.items.append(fragment)
        return f"\n\nZZSTASH{len(self.items) - 1}ZZ\n\n"

    def restore(self, text: str) -> str:
        for _ in range(4):  # fragments may contain other fragments
            text = re.sub(r"<p>ZZSTASH(\d+)ZZ</p>", lambda m: self.items[int(m.group(1))], text)
            text = re.sub(r"ZZSTASH(\d+)ZZ", lambda m: self.items[int(m.group(1))], text)
        return text


def md(text: str, stash: Stash) -> str:
    text = preprocess(text, stash)
    out = markdown.markdown(
        text,
        extensions=["fenced_code", "codehilite", "tables", "attr_list", "sane_lists", "smarty", "toc"],
        extension_configs={
            "codehilite": {"guess_lang": False, "css_class": "hl"},
            "toc": {"permalink": False},
        },
        output_format="html",
    )
    return stash.restore(out)


def video_card(arg: str) -> str:
    vid, title, channel, lang, length = (arg.split("|") + ["", "", "", ""])[:5]
    url = f"https://www.youtube.com/watch?v={vid}"
    badge = f'<span class="badge">{html.escape(lang)}</span>' if lang else ""
    meta = " · ".join(x for x in (html.escape(channel), html.escape(length)) if x)
    return (
        f'<a class="video" href="{url}" target="_blank" rel="noopener">'
        f'<span class="video-play">{icon("play")}</span>'
        f'<span class="video-text"><span class="video-title">{html.escape(title)}</span>'
        f'<span class="video-meta">{meta} {badge}</span>'
        f'<span class="video-url">youtube.com/watch?v={vid}</span></span></a>'
    )


def cert_card(arg: str) -> str:
    name, issuer, url, why = (arg.split("|") + ["", "", "", ""])[:4]
    return (
        f'<a class="certcard" href="{url}" target="_blank" rel="noopener">'
        f'<span class="cert-ico">{icon("award")}</span>'
        f'<span class="video-text"><span class="video-title">{html.escape(name)}</span>'
        f'<span class="video-meta">{html.escape(issuer)}</span>'
        f'<span class="cert-why">{html.escape(why)}</span></span></a>'
    )


def flow_svg(arg: str) -> str:
    nodes = [n.strip() for n in arg.split("|")]
    n = len(nodes)
    w, h, gap = 150, 64, 46
    total = n * w + (n - 1) * gap + 20
    parts = [
        f'<svg class="flow" viewBox="0 0 {total} {h + 24}" role="img" aria-label="{html.escape(" to ".join(nodes))}">',
        '<defs><marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" '
        'orient="auto"><path d="M0 0L10 5L0 10z" fill="#94a3b8"/></marker></defs>',
    ]
    for i, node in enumerate(nodes):
        x = 10 + i * (w + gap)
        c = FLOW_COLORS[i % len(FLOW_COLORS)]
        lines = node.split("/")
        parts.append(f'<rect x="{x}" y="12" width="{w}" height="{h}" rx="14" fill="{c}" opacity=".12"/>')
        parts.append(f'<rect x="{x}" y="12" width="{w}" height="{h}" rx="14" fill="none" stroke="{c}" stroke-width="2"/>')
        y0 = 12 + h / 2 - (len(lines) - 1) * 9 + 5
        for j, line in enumerate(lines):
            weight = "700" if j == 0 else "500"
            size = 15 if j == 0 else 12
            parts.append(
                f'<text x="{x + w / 2}" y="{y0 + j * 18}" text-anchor="middle" font-size="{size}" '
                f'font-weight="{weight}" fill="{c}" font-family="Inter, sans-serif">{html.escape(line)}</text>'
            )
        if i < n - 1:
            parts.append(
                f'<line x1="{x + w + 4}" y1="{12 + h / 2}" x2="{x + w + gap - 6}" y2="{12 + h / 2}" '
                f'stroke="#94a3b8" stroke-width="2.5" marker-end="url(#arr)"/>'
            )
    parts.append("</svg>")
    return f'<figure class="diagram">{"".join(parts)}</figure>'


BLOCK_RE = re.compile(r"^:::(\w+)[ \t]*(.*?)\n(.*?)^:::[ \t]*$", re.M | re.S)


def preprocess(text: str, stash: Stash) -> str:
    def block(m: re.Match) -> str:
        kind, title, body = m.group(1), m.group(2).strip(), m.group(3)
        body = re.sub(r"ZZFENCE(\d+)ZZ", lambda f: fences[int(f.group(1))], body)
        if kind == "figure":
            cap = f"<figcaption>{md_inline(title)}</figcaption>" if title else ""
            return stash.put(f'<figure class="diagram">{body}{cap}</figure>')
        if kind == "exercise":
            q, _, a = body.partition("\n???\n")
            head = f'<div class="ex-title">{icon("pencil")}<span>{md_inline(title)}</span></div>' if title else ""
            return stash.put(
                f'<div class="exercise">{head}<div class="ex-q">{md(q, stash)}</div>'
                f'<details class="ex-a"><summary>Show answer</summary><div>{md(a, stash)}</div></details></div>'
            )
        if kind in CALLOUTS:
            label, ico = CALLOUTS[kind]
            heading = md_inline(title) if title else label
            return stash.put(
                f'<aside class="callout c-{kind}"><div class="callout-head">{icon(ico)}'
                f'<span class="callout-label">{label}</span>'
                f'{"<span class=callout-title>" + heading + "</span>" if title else ""}</div>'
                f'<div class="callout-body">{md(body, stash)}</div></aside>'
            )
        raise ValueError(f"unknown block :::{kind}")

    # Protect fenced code so macros inside code are left alone.
    fences: list[str] = []

    def keep_fence(m: re.Match) -> str:
        lang, attrs, code = m.group(1), m.group(2) or "", m.group(3)
        fm = re.search(r'file=(\S+)', attrs)
        label = f'<div class="codefile">{icon("code")}<span>{html.escape(fm.group(1))}</span></div>' if fm else ""
        fences.append(f"{label}\n\n```{lang}\n{code}```")
        return f"ZZFENCE{len(fences) - 1}ZZ"

    text = re.sub(r"^```(\w*)[ \t]*([^\n]*)\n(.*?)^```[ \t]*$", keep_fence, text, flags=re.M | re.S)
    text = BLOCK_RE.sub(block, text)
    text = re.sub(r"\[\[sim:([\w-]+)\]\]", lambda m: stash.put(sim_tag(m.group(1))), text)
    text = re.sub(r"\[\[video:([^\]]+)\]\]", lambda m: stash.put(video_card(m.group(1))), text)
    text = re.sub(r"\[\[cert:([^\]]+)\]\]", lambda m: stash.put(cert_card(m.group(1))), text)
    text = re.sub(r"\[\[flow:([^\]]+)\]\]", lambda m: stash.put(flow_svg(m.group(1))), text)
    text = re.sub(r"ZZFENCE(\d+)ZZ", lambda m: fences[int(m.group(1))], text)
    return text


def sim_tag(name: str) -> str:
    return (
        f'<figure class="sim" data-sim="{name}"><div class="sim-mount"></div>'
        f'<figcaption class="sim-print-note">Interactive simulation. Open this chapter in the web edition '
        f'(docs/index.html in the repository) to run it.</figcaption></figure>'
    )


def md_inline(text: str) -> str:
    out = markdown.markdown(text, extensions=["smarty"])
    return re.sub(r"^<p>(.*)</p>$", r"\1", out.strip(), flags=re.S)


# ------------------------------------------------------------------ loading


def load_chapters() -> list[Chapter]:
    chapters = []
    for path in sorted(SRC.glob("*.md")):
        raw = path.read_text()
        meta: dict = {}
        if raw.startswith("---\n"):
            head, _, raw = raw[4:].partition("\n---\n")
            for line in head.splitlines():
                k, _, v = line.partition(":")
                meta[k.strip()] = v.strip().strip('"')
        stem = path.stem
        num = int(stem.split("-")[0])
        chapters.append(Chapter(path, meta, raw, number=num, slug=stem))
    return chapters


def render(ch: Chapter) -> None:
    stash = Stash()
    body = md(ch.body, stash)
    # Collect h2 headings for the on-page table of contents.
    ch.toc = re.findall(r'<h2 id="([^"]+)">(.*?)</h2>', body)
    ch.html = body


# ------------------------------------------------------------------ templates


def head(title: str, prefix: str) -> str:
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{html.escape(title)}</title>
<link rel="icon" href="{prefix}../site/assets/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="{prefix}assets/css/book.css">
<link rel="stylesheet" href="{prefix}assets/css/code.css">
<script>try{{if(localStorage.getItem('theme')==='dark')document.documentElement.dataset.theme='dark'}}catch(e){{}}</script>
</head>
"""


def chapter_label(ch: Chapter) -> str:
    return f"Appendix {chr(65 + ch.number - 90)}" if ch.number >= 90 else f"Chapter {ch.number}"


def sidebar(chapters: list[Chapter], current: Chapter | None, prefix: str) -> str:
    out = [
        f'<nav class="sidebar" id="sidebar"><a class="brand" href="{prefix}index.html">'
        f'<span class="brand-mark"><svg viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="14" fill="#1F3BFF"/><path d="M22.5 22.5 C19 16 15.5 12 11 9.5 C19 9.5 26.5 13 31 19.5 Z" fill="#E5243B"/><path d="M44.5 26A14.5 14.5 0 1 0 44.5 44" fill="none" stroke="#fff" stroke-width="7" stroke-linecap="round"/><path d="M41 32 L53 35 L41 38 Z" fill="#E5243B" stroke="#E5243B" stroke-width="1.5" stroke-linejoin="round"/><circle cx="35" cy="31.5" r="2.8" fill="#fff"/></svg></span><span><b>Cardinel</b><small>Field Guide</small></span></a>'
        '<div class="progress-summary"><div class="ps-bar"><div class="ps-fill" id="ps-fill"></div></div>'
        '<span id="ps-text">0 of 0 chapters read</span></div>'
    ]
    last_part = None
    for ch in chapters:
        if ch.part != last_part:
            if last_part is not None:
                out.append("</ol>")
            name, color = PARTS[ch.part]
            label = f"Part {ch.part}" if 0 < ch.part < 6 else ("" if ch.part == 0 else "Part 6")
            out.append(
                f'<div class="toc-part" style="--accent:{color}"><span>{label}</span>{html.escape(name)}</div><ol>'
            )
            last_part = ch.part
        cls = ' class="current"' if current is ch else ""
        num = chr(65 + ch.number - 90) if ch.number >= 90 else ch.number
        out.append(
            f'<li{cls}><a href="{prefix}chapters/{ch.href}" data-slug="{ch.slug}">'
            f'<span class="toc-num">{num}</span><span class="toc-title">{html.escape(ch.title)}</span>'
            f'<span class="toc-done">{icon("check")}</span></a></li>'
        )
    out.append("</ol></nav>")
    return "".join(out)


def topbar(prefix: str) -> str:
    return (
        '<header class="topbar"><button class="icon-btn" id="menu-btn" aria-label="Contents">'
        '<svg viewBox="0 0 24 24" class="ico" fill="none" stroke="currentColor" stroke-width="2">'
        '<path d="M3 6h18M3 12h18M3 18h18"/></svg></button>'
        f'<a class="topbar-title" href="{prefix}index.html">Cardinel Field Guide: {BOOK_TITLE}</a>'
        '<div class="topbar-actions">'
        f'<a class="pill" href="{prefix}fraud-platform-field-guide.pdf">PDF edition</a>'
        '<button class="icon-btn" id="theme-btn" aria-label="Toggle dark mode">'
        '<svg viewBox="0 0 24 24" class="ico" fill="none" stroke="currentColor" stroke-width="2">'
        '<path d="M21 12.8A9 9 0 1111.2 3a7 7 0 009.8 9.8z"/></svg></button></div>'
        '<div class="readbar" id="readbar"></div></header>'
    )


def scripts(prefix: str, sims: list[str]) -> str:
    tags = [f'<script src="{prefix}assets/js/book.js"></script>']
    tags += [f'<script src="{prefix}assets/js/sims/{s}.js"></script>' for s in sims]
    return "\n".join(tags)


def sims_used(text: str) -> list[str]:
    return sorted(set(re.findall(r'data-sim="([\w-]+)"', text)))


def chapter_page(ch: Chapter, chapters: list[Chapter]) -> str:
    i = chapters.index(ch)
    prev_ch = chapters[i - 1] if i > 0 else None
    next_ch = chapters[i + 1] if i + 1 < len(chapters) else None
    name, color = PARTS[ch.part]
    part_label = "Start here" if ch.part == 0 else ("Beyond this book" if ch.part == 6 else f"Part {ch.part} · {name}")
    learn = ch.meta.get("learn", "")
    learn_html = ""
    if learn:
        items = "".join(f"<li>{md_inline(x.strip())}</li>" for x in learn.split(";") if x.strip())
        learn_html = f'<div class="learn"><div class="learn-head">In this chapter you will</div><ul>{items}</ul></div>'
    otp = "".join(f'<li><a href="#{a}">{t}</a></li>' for a, t in ch.toc)
    nav = '<nav class="pager">'
    if prev_ch:
        nav += (
            f'<a class="prev" href="{prev_ch.href}"><small>Previous</small>'
            f'<span>{html.escape(prev_ch.title)}</span></a>'
        )
    else:
        nav += '<a class="prev" href="../index.html"><small>Previous</small><span>Cover</span></a>'
    if next_ch:
        nav += f'<a class="next" href="{next_ch.href}"><small>Next</small><span>{html.escape(next_ch.title)}</span></a>'
    nav += "</nav>"
    return (
        head(f"{ch.title} · {BOOK_TITLE} Field Guide", "../")
        + f'<body class="chapter" data-slug="{ch.slug}" style="--accent:{color}">'
        + topbar("../")
        + '<div class="layout">'
        + sidebar(chapters, ch, "../")
        + '<main class="content"><article class="page">'
        + f'<header class="ch-head"><div class="ch-part">{part_label}</div>'
        + f'<div class="ch-num">{chapter_label(ch)}</div><h1>{html.escape(ch.title)}</h1>'
        + (f'<p class="ch-sub">{html.escape(ch.meta.get("subtitle", ""))}</p>' if ch.meta.get("subtitle") else "")
        + f'<div class="ch-meta"><span>About {ch.meta.get("minutes", "30")} minutes</span></div></header>'
        + learn_html
        + ch.html
        + f'<div class="done-box"><button class="done-btn" id="done-btn" data-slug="{ch.slug}">'
        + f'{icon("check")}<span>Mark chapter as read</span></button></div>'
        + nav
        + "</article></main>"
        + f'<aside class="otp"><div class="otp-head">On this page</div><ol>{otp}</ol></aside>'
        + "</div>"
        + scripts("../", sims_used(ch.html))
        + "</body></html>"
    )


COVER_ART = """<svg class="cover-art" viewBox="0 0 640 360" role="img" aria-label="Events flowing through the platform">
<defs>
<linearGradient id="g1" x1="0" x2="1"><stop offset="0" stop-color="#6366f1"/><stop offset="1" stop-color="#14b8a6"/></linearGradient>
<linearGradient id="g2" x1="0" x2="1"><stop offset="0" stop-color="#f59e0b"/><stop offset="1" stop-color="#f43f5e"/></linearGradient>
</defs>
<g fill="none" stroke-width="3" stroke-linecap="round">
<path d="M40 180 C140 80, 220 80, 320 180 S500 280, 600 180" stroke="url(#g1)" opacity=".9"/>
<path d="M40 200 C140 300, 220 300, 320 200 S500 100, 600 200" stroke="url(#g2)" opacity=".9"/>
</g>
<g font-family="Inter, sans-serif" font-size="13" font-weight="700" text-anchor="middle">
<g transform="translate(40 190)"><circle r="30" fill="#4f46e5"/><text y="5" fill="#fff">EVENTS</text></g>
<g transform="translate(180 105)"><circle r="30" fill="#0d9488"/><text y="5" fill="#fff">KAFKA</text></g>
<g transform="translate(320 190)"><circle r="30" fill="#0284c7"/><text y="5" fill="#fff">SPARK</text></g>
<g transform="translate(180 275)"><circle r="30" fill="#d97706"/><text y="5" fill="#fff">MODEL</text></g>
<g transform="translate(460 105)"><circle r="30" fill="#dc2626"/><text y="5" fill="#fff">REDIS</text></g>
<g transform="translate(460 275)"><circle r="30" fill="#7c3aed"/><text y="5" fill="#fff">API</text></g>
<g transform="translate(600 190)"><circle r="30" fill="#e11d48"/><text y="5" fill="#fff">ALERT</text></g>
</g>
<g class="cover-dots">
<circle r="5" fill="#fff"><animateMotion dur="5s" repeatCount="indefinite" path="M40 180 C140 80, 220 80, 320 180 S500 280, 600 180"/></circle>
<circle r="5" fill="#fff"><animateMotion dur="5s" begin="1.6s" repeatCount="indefinite" path="M40 180 C140 80, 220 80, 320 180 S500 280, 600 180"/></circle>
<circle r="5" fill="#fde68a"><animateMotion dur="6s" begin=".8s" repeatCount="indefinite" path="M40 200 C140 300, 220 300, 320 200 S500 100, 600 200"/></circle>
<circle r="5" fill="#fde68a"><animateMotion dur="6s" begin="3.2s" repeatCount="indefinite" path="M40 200 C140 300, 220 300, 320 200 S500 100, 600 200"/></circle>
</g>
</svg>"""


def index_page(chapters: list[Chapter]) -> str:
    cards = []
    by_part: dict[int, list[Chapter]] = {}
    for ch in chapters:
        by_part.setdefault(ch.part, []).append(ch)
    for part, chs in by_part.items():
        name, color = PARTS[part]
        label = "Start here" if part == 0 else ("Part 6" if part == 6 else f"Part {part}")
        items = "".join(
            f'<li><a href="chapters/{c.href}" data-slug="{c.slug}"><span class="toc-num">'
            f'{chr(65 + c.number - 90) if c.number >= 90 else c.number}</span>{html.escape(c.title)}'
            f'<span class="toc-done">{icon("check")}</span></a></li>'
            for c in chs
        )
        cards.append(
            f'<section class="part-card" style="--accent:{color}"><div class="part-label">{label}</div>'
            f"<h3>{html.escape(name)}</h3><ol>{items}</ol></section>"
        )
    first = chapters[0]
    return (
        head(f"{BOOK_TITLE}: Field Guide", "")
        + '<body class="home">'
        + topbar("")
        + '<div class="layout">'
        + sidebar(chapters, None, "")
        + '<main class="content"><div class="cover">'
        + '<div class="cover-text"><div class="eyebrow">The Cardinel Field Guide, an interactive textbook</div>'
        + f"<h1>{BOOK_TITLE}</h1><p class='cover-sub'>{BOOK_SUBTITLE}</p>"
        + "<p>This book teaches every technology inside Cardinel, a working fraud detection platform, from the Linux "
        + "shell to Kubernetes, from a Python dictionary to a gradient-boosted model, by following one card "
        + "transaction on its 50-millisecond journey. Read a chapter, play with its simulation, then run the "
        + "same thing on the real platform.</p>"
        + f'<div class="cover-cta"><a class="btn primary" href="chapters/{first.href}">Start reading</a>'
        + '<a class="btn" href="fraud-platform-field-guide.pdf">Download the PDF</a>'
        + '<a class="btn" href="../site/index.html">Cardinel product site</a>'
        + f'<a class="btn" href="{REPO_URL}" target="_blank" rel="noopener">The platform on GitHub</a></div></div>'
        + COVER_ART
        + "</div>"
        + '<div class="how">'
        + '<div class="how-step"><b>1</b><h4>Read</h4><p>Each chapter starts from zero: what the tool is, where it came from, and the problem it solves.</p></div>'
        + '<div class="how-step"><b>2</b><h4>Play</h4><p>Simulations mirror the real platform. Change a setting and watch what breaks.</p></div>'
        + '<div class="how-step"><b>3</b><h4>Run it</h4><p>"Try it on the platform" boxes give the exact commands for the running system.</p></div>'
        + '<div class="how-step"><b>4</b><h4>Go further</h4><p>Hand-picked videos (English and Hindi), optional exercises with answers, and a certification for each skill.</p></div>'
        + "</div>"
        + '<div class="parts">'
        + "".join(cards)
        + "</div></main></div>"
        + scripts("", [])
        + "</body></html>"
    )


def print_page(chapters: list[Chapter]) -> str:
    toc = []
    last_part = None
    for ch in chapters:
        if ch.part != last_part:
            name, color = PARTS[ch.part]
            label = "" if ch.part == 0 else (f"Part {ch.part} · " if ch.part < 6 else "Part 6 · ")
            toc.append(f'<div class="ptoc-part" style="color:{color}">{label}{html.escape(name)}</div>')
            last_part = ch.part
        num = chr(65 + ch.number - 90) if ch.number >= 90 else ch.number
        toc.append(f'<a class="ptoc-item" href="#ch-{ch.slug}"><span>{num}</span>{html.escape(ch.title)}</a>')
    body = []
    last_part = None
    for ch in chapters:
        name, color = PARTS[ch.part]
        if ch.part != last_part and 0 < ch.part:
            body.append(
                f'<section class="part-page" style="--accent:{color}"><div class="pp-label">'
                f'{"Part " + str(ch.part)}</div><h1>{html.escape(name)}</h1></section>'
            )
        last_part = ch.part
        learn = ch.meta.get("learn", "")
        learn_html = ""
        if learn:
            items = "".join(f"<li>{md_inline(x.strip())}</li>" for x in learn.split(";") if x.strip())
            learn_html = f'<div class="learn"><div class="learn-head">In this chapter you will</div><ul>{items}</ul></div>'
        chapter_html = ch.html.replace("<details ", "<details open ")
        chapter_html = re.sub(r'id="([^"]+)"', lambda m: f'id="{ch.slug}-{m.group(1)}"', chapter_html)
        body.append(
            f'<article class="page print-ch" id="ch-{ch.slug}" style="--accent:{color}">'
            f'<header class="ch-head"><div class="ch-part">{html.escape(name)}</div>'
            f'<div class="ch-num">{chapter_label(ch)}</div><h1>{html.escape(ch.title)}</h1>'
            + (f'<p class="ch-sub">{html.escape(ch.meta.get("subtitle", ""))}</p>' if ch.meta.get("subtitle") else "")
            + f"</header>{learn_html}{chapter_html}</article>"
        )
    all_html = "".join(body)
    return (
        head(f"{BOOK_TITLE}: Field Guide (print)", "")
        + '<body class="print">'
        + '<section class="print-cover"><div class="eyebrow">An interactive textbook · PDF edition</div>'
        + f"<h1>{BOOK_TITLE}</h1><p class='cover-sub'>{BOOK_SUBTITLE}</p>{COVER_ART}"
        + "<p class='print-cover-note'>The web edition (docs/index.html in the repository) has the same text plus "
        + "runnable simulations. In this PDF each simulation shows its starting state.</p></section>"
        + f'<section class="print-toc"><h2>Contents</h2>{"".join(toc)}</section>'
        + all_html
        + scripts("", sims_used(all_html))
        + "</body></html>"
    )


def main() -> None:
    chapters = load_chapters()
    for ch in chapters:
        render(ch)
    OUT.mkdir(exist_ok=True)
    for old in OUT.glob("*.html"):
        old.unlink()
    for ch in chapters:
        (OUT / ch.href).write_text(chapter_page(ch, chapters))
    (ROOT / "index.html").write_text(index_page(chapters))
    (ROOT / "print.html").write_text(print_page(chapters))
    from pygments.formatters import HtmlFormatter

    light = HtmlFormatter(style="friendly").get_style_defs(".hl")
    dark = HtmlFormatter(style="github-dark").get_style_defs("[data-theme=dark] .hl")
    (ROOT / "assets" / "css" / "code.css").write_text(light + "\n" + dark + "\n")
    words = sum(len(re.sub(r"<[^>]+>", " ", c.html).split()) for c in chapters)
    print(f"built {len(chapters)} chapters, about {words:,} words")


if __name__ == "__main__":
    main()
