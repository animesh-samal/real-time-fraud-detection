"""Build the Cardinel site: wraps each page body in _src/pages with the shared layout.

Usage: python site/_src/build.py
Front matter: the first lines of each page, `key: value`, end at a line `---`.
Keys: title, desc (meta description and claude:search), bare (no header/footer, for the deck).
"""
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
NAV = [
    ("index.html", "Overview"),
    ("solution.html", "Solution brief"),
    ("value.html", "Value case"),
    ("security.html", "Security"),
    ("faq.html", "FAQ"),
    ("deck.html", "Pitch deck"),
    ("one-pager.html", "One-pager"),
    ("brand.html", "Brand"),
]
FONTS = ('<link rel="preconnect" href="https://fonts.googleapis.com">'
         '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&'
         'family=Manrope:wght@600;700;800&family=IBM+Plex+Mono:wght@500&display=swap">')

HEAD = """<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title}</title>
<meta name="claude:search" content="{desc}">
<meta name="description" content="{desc}">
<link rel="icon" href="assets/favicon.svg" type="image/svg+xml">
{fonts}
<link rel="stylesheet" href="assets/cardinel.css">
<script>new MutationObserver(()=>{{for(const c of document.querySelectorAll('.stack td:not([data-l])')){{let i=0,p=c;while(p=p.previousElementSibling)i+=p.colSpan;c.dataset.l=c.closest('table').rows[0].cells[i]?.textContent||''}}}}).observe(document,{{childList:true,subtree:true}})</script>
</head>
<body>
"""

FOOT = """<footer class="foot"><div class="wrap">
<a class="logo" href="index.html" style="color:#fff"><img src="assets/logo-mark.svg" alt="">Cardinel</a>
<small>Cardinel is a real-time fraud decisioning platform. Performance figures on this site were measured on the Cardinel reference stack with synthetic PaySim-style data on a single 4 vCPU host. Results on production data will differ and are established during a pilot.</small>
</div></footer>
"""


def header(current: str) -> str:
    links = "".join(
        f'<a href="{href}"{" aria-current=\"page\"" if href == current else ""}>{label}</a>' for href, label in NAV
    )
    return (f'<header class="top"><div class="wrap"><a class="logo" href="index.html">'
            f'<img src="assets/logo-mark.svg" alt="">Cardinel</a><nav class="nav" aria-label="Site">{links}</nav></div></header>\n')


def build() -> None:
    for src in sorted((ROOT / "_src" / "pages").glob("*.html")):
        meta, body = {}, src.read_text().split("\n---\n", 1)
        for line in body[0].splitlines():
            k, _, v = line.partition(":")
            meta[k.strip()] = v.strip()
        html = HEAD.format(title=meta["title"], desc=meta["desc"], fonts=FONTS)
        if meta.get("bare"):
            html += body[1] + "</body>\n</html>\n"
        else:
            html += header(src.name) + "<main>\n" + body[1] + "</main>\n" + FOOT + "</body>\n</html>\n"
        (ROOT / src.name).write_text(html)
        print("built", src.name)


if __name__ == "__main__":
    build()
