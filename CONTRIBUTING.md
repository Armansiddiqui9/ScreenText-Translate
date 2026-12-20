# Contributing to ScreenText Translate

Thanks for helping. This is a small vanilla-JavaScript Chrome extension (Manifest V3)
with no build step, so you can change a file, reload the extension and see the result.

By taking part you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md). Security
problems go through [SECURITY.md](SECURITY.md), not public issues.

## Development setup

You need a Chromium browser (Chrome, Edge or Brave, version 116 or later) and, for the
checks and tests, Node.js 18 or later. There are no runtime dependencies.

1. Clone the repository.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and choose the repository folder (the one with `manifest.json`).
4. After editing code, press the reload arrow on the extension card, then reload the tab
   you are testing on. Content script changes need a tab reload; service worker and
   offscreen changes need the extension reload.

Where to look for logs:

* Service worker (translation engine, screenshots, routing): `chrome://extensions` →
  ScreenText Translate → **service worker**.
* Offscreen document (OCR): same card → **Inspect views: offscreen.html**.
* Content script and overlays: the DevTools console of the page itself.

## Project structure

```
manifest.json     MV3 manifest, shortcuts, permissions
background.js     Service worker: translation engine (context packing, cache, retries, priority), screenshots, routing
offscreen.js      Offscreen document: Tesseract worker pool, tiling, paragraph reconstruction, OCR cache
content.js        Page text (block-level translation), image overlays (layout, incremental scroll), snip, result card
popup.html/css/js Toolbar popup
langs.js          Shared language table (Google code, name, Tesseract code) and default settings
lib/              Vendored tesseract.js, WASM core and the bundled English model (do not edit)
icons/            Extension icons
docs/             Screenshots and the store listing draft
scripts/          Maintenance scripts (build-zip.mjs)
tests/            Developer-only test harnesses (never shipped)
```

Everything outside `tests/`, `docs/`, `scripts/` and `.github/` ends up in the release zip,
so keep that list tidy.

## Checks and tests

```bash
npm run check              # node --check on every top-level .js file
npm run build              # writes dist/screentext-translate-v<version>.zip
npm run test:portability   # available when tests/portability exists
```

The harnesses live in `tests/`, one folder per area:

* `tests/ocr/` exercises the OCR pipeline and paragraph reconstruction.
* `tests/overlay/` exercises the overlay layout engine.
* `tests/portability/` checks that the code does not depend on a particular machine or
  browser profile. CI runs it.

Each folder is self-contained. If it has its own `package.json`, run `npm install` inside
that folder first (its `node_modules/` and outputs are git-ignored), then follow the
instructions in that folder. Harnesses are developer tools: they must not be needed to load
the extension, and nothing in `tests/` is packaged.

Most behaviour (page translation, OCR on real scans, scrolling) still needs a manual check
in the browser. In your PR, say which pages or images you tried.

## Code style

Match the code that is already there.

* Vanilla JavaScript, no framework, no bundler, no transpiler. Files are loaded as written.
* 2-space indentation, single quotes, semicolons, `const`/`let` (no `var`), LF line endings.
  `.editorconfig` covers the basics.
* Comments explain **why** (a constraint, a browser quirk, a trade-off), not what the line
  does. Keep the block comment at the top of a section current when you change behaviour.
* No `console.log` left behind. `console.warn` is fine for failures that are handled.
* No new runtime dependencies and no remote code. Every new network request must be
  described in [PRIVACY.md](PRIVACY.md) and the store listing.
* Do not edit files in `lib/`. To upgrade tesseract.js, replace the files, keep the licence
  files next to them and update [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
* The user's text and screenshots must never be sent anywhere except the translation
  request described in [PRIVACY.md](PRIVACY.md).

## Adding a language

Languages are defined in one place: the table `L` in `langs.js`. Each row is
`[Google Translate code, display name, Tesseract code or null]`.

1. Find the language's code in the
   [Google Translate list](https://cloud.google.com/translate/docs/languages) and, for OCR,
   its [Tesseract code](https://tesseract-ocr.github.io/tessdoc/Data-Files-in-different-versions.html)
   (for example `deu` for German). Use `null` if Tesseract has no model for it.
2. Add the row in alphabetical order by display name.
3. If browsers report a different tag than Google uses (like `iw` for Hebrew), add it to
   `ALIAS` in `langs.js`.
4. The popup lists, the OCR language picker and the OCR model download all read from this
   table, so nothing else needs editing. OCR models for languages other than English are
   downloaded on first use from `@tesseract.js-data/<code>`, so check that
   `https://cdn.jsdelivr.net/npm/@tesseract.js-data/<code>@1.0.0/4.0.0_best_int/<code>.traineddata.gz`
   exists.
5. Test it: pick the language as the target and translate a page; for OCR, pick it under
   **Image text language** and read an image in that script. Add a line to `CHANGELOG.md`.

## Pull request checklist

Before you open a PR:

- [ ] `npm run check` passes, and the relevant `tests/` harnesses pass.
- [ ] I loaded the extension unpacked and tried the change on a real page (and an image or
      scan if it touches OCR or overlays).
- [ ] I did not edit vendored files (`lib/`).
- [ ] No debug logging, commented-out code, personal paths or keys.
- [ ] New or changed network access, storage or permissions are reflected in `PRIVACY.md`,
      `docs/STORE_LISTING.md` and the manifest.
- [ ] User-visible changes are in `README.md` and under *Unreleased* in `CHANGELOG.md`.
- [ ] The PR is focused: one change, with a description of why.

## Reporting bugs and ideas

Use the issue templates. For bugs, include the browser and version, the kind of page (text
page, image, scan, canvas, video), steps to reproduce, a screenshot, and console output from
the service worker and the offscreen document.

## Releasing (maintainers)

1. Update `version` in `manifest.json` and `package.json`, and move the *Unreleased*
   section of `CHANGELOG.md` under the new version and date.
2. Run `npm run check` and `npm run build` (the build fails if the two versions differ).
3. Merge to `master`, then tag the merge commit and push: `git tag vX.Y.Z && git push origin vX.Y.Z`.
   The *Release* workflow checks the tag is on `master` and matches `manifest.json` and
   `CHANGELOG.md`, runs the checks and tests, builds the zip, and publishes a GitHub Release
   with the zip and a `SHA256SUMS` file attached, using that version's `CHANGELOG.md` section
   as notes. When it succeeds, the *Deploy homepage* workflow runs by itself and points the
   homepage's Download buttons at the new zip (it writes `release.json` into the deployed site).
