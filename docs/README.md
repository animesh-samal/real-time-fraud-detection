# Field Guide

A textbook for engineers new to this stack. It teaches every technology in the platform, from the Linux shell to Kubernetes, through the platform's own code, with interactive simulations, hands-on exercises, verified video recommendations and certification paths.

## Read it

| Edition | How to open |
|---|---|
| Website | Open `docs/index.html` in a browser. Works offline from the file system; no server needed. |
| PDF | `docs/fraud-platform-field-guide.pdf` (313 pages). Same text; simulations appear as their starting state. |

## Contents

| Part | Chapters |
|---|---|
| Start here | 1. The big picture and lab setup |
| 1. Foundations | 2. Linux · 3. Networking and HTTP · 4. Git · 5–6. Python · 7. Data structures and algorithms · 8. NumPy and pandas |
| 2. Data in motion | 9. Streaming fundamentals · 10. Kafka and Redpanda · 11. Spark Structured Streaming and Databricks · 12. Redis |
| 3. Machine learning | 13. ML foundations · 14. Features and leakage · 15. Trees and LightGBM · 16. MLflow and MLOps |
| 4. Serving models | 17. FastAPI · 18. Shadow deployment · 19. Performance and load testing |
| 5. Shipping and operating | 20. Docker · 21. Kubernetes and kind · 22. Prometheus and Grafana · 23. GitHub Actions |
| 6. Beyond this book | 24. Where to go next · Glossary · Command cheat sheet |

Each chapter has a simulation, code walkthroughs, a "try it on the platform" exercise, videos, a certification suggestion and optional exercises with answers.

## Edit and rebuild

Chapters are Markdown files in `docs/_src/chapters/`. Simulations are plain JavaScript in `docs/assets/js/sims/`.

```bash
pip install markdown pygments
python docs/_src/build.py          # regenerate the HTML
node docs/_src/make_pdf.mjs        # regenerate the PDF (Node and Playwright)
```

## Publishing

The site is static and can be served by GitHub Pages from the `docs/` folder (Settings → Pages). Pages on private repositories requires a paid GitHub plan; otherwise share the PDF.
