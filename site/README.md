# Cardinel website and sales kit

A static, dependency-free website for business leaders, stakeholders and technical buyers. Open `index.html` in a browser, or host the folder on any static host (GitHub Pages, Netlify, S3, an internal web server) and share links to individual pages.

| Page | Audience | Purpose |
|---|---|---|
| `index.html` | Everyone | Product overview |
| `one-pager.html` | Executives | Single-page summary; prints cleanly |
| `deck.html` | Meetings | Pitch deck, 11 slides; arrow keys to navigate, `#s-<name>` links to a slide |
| `solution.html` | Architects, engineering | Architecture, features, API, deployment, measured performance |
| `value.html` | Business owners | Value estimator using the buyer's own inputs |
| `security.html` | Security, risk, compliance | Deployment model, data handling, controls, governance |
| `faq.html` | Everyone | Questions grouped by audience |
| `brand.html` | Internal | Name usage, logo, colour, typography, voice, approved claims |

## Editing

Page bodies live in `_src/pages/`. Shared header, footer and metadata are added by the build script:

```bash
python site/_src/build.py
```

Brand tokens are in `assets/cardinel.css`; logo files are in `assets/`.

## Claims policy

Every figure on the site was measured on the Cardinel reference stack and is shown with its conditions (see the Results table in the repository README). Do not add customers, testimonials or results that have not been measured.
