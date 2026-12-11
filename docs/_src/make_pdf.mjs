// Render docs/print.html to docs/fraud-platform-field-guide.pdf with headless Chromium.
// Usage, from the repository root, after `python docs/_src/build.py`:
//   npm install playwright   (once; or use a global install)
//   node docs/_src/make_pdf.mjs
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const docs = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1100, height: 1400 } });
await page.goto(pathToFileURL(path.join(docs, "print.html")).href, { waitUntil: "load" });
await page.emulateMedia({ media: "print" });
await page.waitForTimeout(1500); // let simulations draw their first frame
await page.pdf({
  path: path.join(docs, "fraud-platform-field-guide.pdf"),
  format: "A4",
  printBackground: true,
  displayHeaderFooter: true,
  headerTemplate: "<span></span>",
  footerTemplate:
    '<div style="width:100%;font-family:Inter,sans-serif;font-size:8px;color:#94a3b8;padding:0 18mm;display:flex;justify-content:space-between">' +
    '<span>Real-Time Fraud Detection: Field Guide</span><span class="pageNumber"></span></div>',
  margin: { top: "18mm", bottom: "20mm", left: "16mm", right: "16mm" },
});
await browser.close();
console.log("wrote docs/fraud-platform-field-guide.pdf");
