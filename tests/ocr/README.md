# OCR end-to-end harness (dev only)

Not part of the extension: nothing here is referenced by `manifest.json`, and no `node_modules` lives in the project.

```
node tests/ocr/run.js            # whole suite, prints the table
node tests/ocr/run.js --only spread_es,dlg_es_dash --prof --text --bad
node tests/ocr/run.js --js tests/ocr/baseline/offscreen.before.js   # the offscreen.js from before the tuning, for A/B
```

What it does: serves the project folder on a local port, launches the installed Chrome/Edge headless (puppeteer-core),
opens `harness.html` (loads `lib/tesseract.min.js` + the real `offscreen.js` behind a small `chrome.*` stub) and posts every
test image as a grayscale PNG data URL, the way `content.js` does. Replies are scored against the ground truth stored next
to each image (`images/<id>.json`).

* Dependencies are installed outside the project, in `D:/tmp/stt-e2e` (or `STT_E2E_DIR`), on first run (`npm i puppeteer-core`).
  Language data for spa/fra/deu is downloaded there once and served in place of the CDN mirrors. `CHROME_PATH` overrides the browser.
* `--cores N` (default 4) is the `hardwareConcurrency` the page sees, i.e. the worker pool size (N-1). The timings are those of
  THIS machine; compare `cpu` (summed worker time) when moving between machines.
* Test images are generated from `cases.js` (HTML rendered in headless Chrome, then blur + noise + JPEG). `--regen` rebuilds them
  (needed after editing `cases.js`, which also rewrites the ground-truth json).
* `offscreen.js` has a dev-only hook, `globalThis.__STT_PROF`, which the harness sets to collect per-stage / per-tile timings.

Columns: `cold` first image of a language (includes starting the workers), `warm` median of cache-busted repeats, `cpu` summed
recognise time over all tiles, `tiles`, `f` scale factor, `acc%` character accuracy (order independent, per expected
paragraph, case-insensitive), `para ok` expected paragraphs that came back as exactly one OCR paragraph containing only them,
`split` / `merge` / `miss` structure errors, `roles` header/heading roles recognised, `!role` body returned as header/heading,
`maxLen` longest returned paragraph (`!` = over the 1200 character cap), `hit` time of a result-cache reply.
