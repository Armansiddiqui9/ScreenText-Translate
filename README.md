# ScreenText Translate

Translate **everything you can see**: page text, and the text *inside* images, scanned book pages, canvases, screenshots and paused videos. It runs as a Chrome extension (Manifest V3). OCR runs on your computer, and you don't need an API key.

<p align="center">
  <img src="docs/screenshots/page.png" width="760" alt="A Spanish article translated to English in place, with the read-aloud player open and the sentence being read highlighted">
</p>

<p align="center">
  <img src="docs/screenshots/popup.png" width="280" alt="The ScreenText Translate popup: language pair, Show original, status and tools">
  &nbsp;&nbsp;
  <img src="docs/screenshots/card.png" width="480" alt="The result card after Select area: the translation with Original, Listen and Copy">
</p>

<sub>Top: a page translated in place while it is read aloud. Bottom: the toolbar popup, and the result card from Select area. They share one dark look with the [homepage](site/): near-black surfaces, a single mint accent and pixel-notched corners.</sub>

---

## What it does

| | |
|---|---|
| **Page text** | Translates every paragraph. Text inside links, bold and italics is sent together with its paragraph, so sentences keep their meaning. It also covers shadow DOM, iframes, infinite scroll and single-page apps. |
| **Text in images** | Takes a screenshot of the visible tab and reads it with the bundled Tesseract OCR engine. The translation is painted over the original, matched to the paper colour and font size. |
| **Books & scans** | Rebuilds paragraphs in reading order across two-page spreads, so a sentence that runs from the left page onto the right one is translated as one sentence. Page headers are read separately. |
| **Scrolling** | Text that's already translated stays put. Only newly revealed text is read, and it appears below as you scroll, with no flicker or re-reading. |
| **Page flips** | Detects when an image or canvas changes and reads the new page. Pages you've seen before come back instantly from the cache. |
| **Area select** | Press <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>S</kbd> and drag a box over anything on screen, such as a video frame, a PDF or a photo. |

### Translation quality without an API key

The extension uses Google's free web translation endpoint. It doesn't send text one line at a time. Instead:

* **Whole documents, not fragments.** Consecutive paragraphs are packed into one request as marked-up HTML (`<p i="0">…</p><p i="1">…</p>`), so the translator sees surrounding sentences, pronouns and terms. The answer is split back using the markers. If the markers come back damaged, those items are re-sent one by one, so a translation can never land in the wrong place.
* **Inline formatting kept.** Each text node in a paragraph is wrapped as `<a i="N">`, so links and bold words stay attached to the right translated words.
* **OCR paragraphs healed.** Lines are regrouped into real paragraphs: across OCR tile cuts, across the gap between two pages, with hyphenated words rejoined and running headers separated.

### Speed

* The OCR engine starts warming up as soon as translation is switched on, with a pool of workers sized to your CPU and memory (1 on a 2-core laptop, up to 5 on big machines).
* Each image is read once, at the scale Tesseract likes best (about 38 px per line). That scale is estimated before reading, not by reading twice.
* Each page is cut into tiles that are read in parallel, and the cuts only fall on blank rows.
* Recent OCR results are kept, keyed by the image's pixels, so flipping back to a page is instant.
* Up to 6 translation requests run at once. Text on screen goes first, and identical requests are merged.
* Translations are cached across browser restarts. You can turn this off with **Remember translations**.
* The OCR language that worked for a site is remembered for the browser session, so the "wrong language, read again" step happens at most once per site.

Measured numbers (requests and time per page, OCR accuracy and speed, read-aloud latency), the rate-limit analysis and the list of known weak spots are in [BENCHMARKS.md](BENCHMARKS.md). Those timings come from one laptop, so use them as a guide, not a promise.

---

## Install (2 minutes)

Free and open source (MIT). There is no store, no account and no fee: you download a zip and load it into your browser once.

**Works in** Chrome, Microsoft Edge, Brave and other Chromium browsers, version 116 or later.

1. **Download.** Open [Releases](https://github.com/Armansiddiqui9/ScreenText-Translate/releases/latest) and download `screentext-translate-v<version>.zip` from **Assets**. (Not "Source code".)
2. **Unzip it to a folder you will keep**, for example `Documents\Extensions\ScreenText-Translate`. Chrome reads the extension from that folder every time it starts, so don't delete or move it afterwards. On Windows use right-click, **Extract All...**; don't load from inside the zip.
3. **Open the extensions page:** `chrome://extensions` (Edge: `edge://extensions`, Brave: `brave://extensions`).
4. **Turn on Developer mode** (top right; in Edge it is in the left sidebar).
5. Click **Load unpacked** and choose the folder that directly contains `manifest.json`.
6. **Pin it:** puzzle-piece icon, then the pin next to ScreenText Translate.
7. Reload tabs that were already open. Clicking the popup also switches the extension on for the current tab.

Chrome shows a "Disable developer mode extensions" notice at start-up for extensions loaded this way. That is normal; dismiss it, don't click Disable.

**Updating.** Unpacked extensions don't update themselves. Download the new zip, copy its contents over the same folder, then press the reload arrow on the extension's card and reload your tabs. Your settings are kept.

**No release yet, or you want the newest code?** Clone the repo (`git clone https://github.com/Armansiddiqui9/ScreenText-Translate.git`) and load the cloned folder in step 5. Or build the zip yourself, see [Build from source](#build-from-source).

Step-by-step help with screenshots of every step, updating, uninstalling and troubleshooting: [docs/INSTALL.md](docs/INSTALL.md).

## Quick start

1. Open any web page in a language you don't read.
2. Click the ScreenText Translate icon and choose your language, then press **Translate this page** (or press <kbd>Alt</kbd>+<kbd>T</kbd>).
3. Text on the page is translated in place. Text inside images, scans and canvases is read by the built-in OCR and translated too, so give it a moment the first time.
4. Need just one spot, such as a video frame, a PDF or a photo? Press <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>S</kbd> and drag a box over it. A result card appears with **Original**, **Listen** and **Copy**.
5. Want it read to you? Press <kbd>Alt</kbd>+<kbd>R</kbd>. It reads the selected text, or the text on the screen, in a natural voice. Press it again to pause or resume.
6. Press <kbd>Alt</kbd>+<kbd>T</kbd> again to go back to the original page.

## Use

| Action | How |
|---|---|
| Translate / restore the page | Toolbar icon → **Translate this page**, or <kbd>Alt</kbd>+<kbd>T</kbd> |
| Translate an area of the screen | <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>S</kbd>, then drag |
| Translate a selection | Select text → right-click → **Translate selected text** |
| Translate one image | Right-click the image → **Translate text in this image** |
| See the original | Hover a translated image label (it fades) or translated text (tooltip) |
| Read aloud | <kbd>Alt</kbd>+<kbd>R</kbd>, popup → **Read aloud**, or right-click → **Read aloud**. Reads the selection if there is one, otherwise the text on the screen from the top down. Press again to pause or resume |
| Use the result card | After area select or a selection translate: **Original** shows the source text, **Listen** reads the translation aloud (pause, resume, restart, speed), **Copy** copies it |
| Re-read images | Popup → **Rescan images** (useful for paused videos) |
| Always translate a site | Popup → **Always translate example.com** |

Change the shortcuts at `chrome://extensions/shortcuts`.

### Popup settings

* **From / To.** Click a language to search; recently used targets are listed first. The swap button works once a source language is set.
* **Page text / Text in images.** Turn either part on or off.
* **Original on hover.** Shows the original text when you point at a translation.
* **Keep going across pages.** Translation stays on as you follow links in the tab.
* **Remember translations.** Keeps a translation cache on this computer so pages you revisit load instantly. Turning it off deletes the cache.
* **Image text language.** Leave it on *Auto*, or pick the language if a picture is in a different language than its page. English OCR is bundled; other languages download once on first use.
* **Read aloud** (its own fold inside Settings). **Voice engine** (browser voices or the optional neural voice), the voice used for your target language (*Automatic* picks the most natural one installed), a **Preview** button, the reading **Speed**, and **Offline voices only** if you never want text sent to an online voice.
* **Advanced → API key.** Optional. You can paste a Google Cloud Translation key if the free endpoint starts throttling you (HTTP 429).

---

### Read aloud

Two voice engines: **Browser voices** (default, instant) and an optional **Neural voice** that runs on your own graphics card (see below).

The voices are the ones your browser already has; the extension adds no voice files and sends nothing anywhere for speech.

* **Natural voice.** *Automatic* ranks every installed voice for the language: Microsoft's "Natural" voices (Edge) first, then Google's, then macOS Premium/Enhanced, then plain system voices; novelty and robotic ones last. Text is cleaned first (links, emoji, markdown, bullets, SHOUTED headings) and read one sentence at a time, with real pauses at sentence and paragraph ends, so it sounds like reading and not like a machine running on.
* **Starts where it left off.** Pause and resume continue at the word (or the sentence, for voices that do not report words). Close the player, switch tabs or leave the page: the next **Read aloud** on that page continues from the sentence you stopped at, with a **From screen** button to start at the top of the screen instead. The result card remembers its place too.
* **Follows along.** The sentence being read is highlighted and the page scrolls with it. Scroll by yourself and it stops following, with a button to jump back.
* **Right voice per block.** Each block of text is read with a voice for its own language, so a translated page is read in your language and a foreign quote in its own.
* **Left out of the reading:** hidden and off-screen text, menus and buttons, code blocks, and everything behind an open dialog.

* **Neural voice (optional, English).** Popup → Settings → **Read aloud** → **Voice engine** → *Neural voice*. It downloads an open AI voice model once (about 326 MB, kept in the browser) and runs it on your graphics card through WebGPU: no account, no API key, and what you read never leaves the computer. Sentences are made ahead of the voice, so reading is gapless; pause and resume continue at the exact moment; tone follows the punctuation of the text, in a measured way that suits books. It needs a computer with WebGPU (most computers from the last few years); without one, or for other languages, the best browser voice is used automatically. **Remove** deletes the model.
* **Pictures too.** On a page translated by OCR (a book scan, a screenshot), the translated labels are what is read, in book order (left page, then right page; running heads and page numbers skipped), and the highlight sits on the label being read.

First use: Chrome only lets a page speak after you have clicked somewhere on it. If you start reading with the shortcut on a page you have not clicked, the player says so; one click on **play** starts it, and it works by shortcut after that.

## How it's built

```
manifest.json     MV3 manifest, shortcuts, permissions
background.js     Service worker: translation engine (context packing, cache, retries, priority), screenshots, routing
tts-offscreen.mjs Neural voice engine (Kokoro on WebGPU) in the offscreen page; lib/tts/ holds its runtime
offscreen.js      Offscreen document: Tesseract worker pool, tiling, paragraph reconstruction, OCR cache
content.js        Page text (block-level translation), image overlays (layout, incremental scroll), snip, result card
popup.html/css/js Toolbar popup (same dark look as the homepage)
fonts/            Hanken Grotesk, Newsreader and IBM Plex Mono (Latin WOFF2) used by the popup
site/             The homepage (GitHub Pages); not part of the extension zip
langs.js          Shared language table (Google code ↔ name ↔ Tesseract code) and default settings
speech.js         Read-aloud engine: voice ranking, text clean-up, sentence chunking, pause/resume, Chrome speech workarounds
lib/              tesseract.js + WASM core + bundled English model
docs/             Install guide, screenshots and store listing draft
BENCHMARKS.md     Benchmarks and architecture audit (translation, OCR, read aloud)
scripts/          build-zip.mjs (release package)
tests/            Developer-only test harnesses
```

Message flow for an image: `content.js` captures the visible tab, sends a native-resolution grayscale crop to `background.js`, which passes it to `offscreen.js`. Paragraphs come back with their segments and line pitch. Those go to the translator in `html` mode, and `content.js` lays the translations out. Each layout box stays inside its own column, never runs into the next paragraph, and the whole page shares one body font size.

## Limits

* Chrome doesn't allow extensions on `chrome://` pages, the Chrome Web Store, or its built-in PDF viewer. For PDFs, use area select (<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>S</kbd>), which reads pixels.
* Local `file://` pages need **Allow access to file URLs**, and Incognito windows need **Allow in Incognito**, both on the extension's details page.
* On ChromeOS the area-select shortcut is <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>X</kbd> (Alt+Shift+S opens the system tray there).
* Images inside iframes are not read automatically; use area select for those.
* OCR reads pixels, so stylised, tiny, rotated or very low-contrast text can be missed.
* Very long translations in a small space are shrunk (to about 62% of the body size) and finally cut with "…". Hover to see the original.
* Read aloud uses the voices installed in your browser and system. If none exists for a language, the player says so (add one in your system's speech settings). Text inside images is only read after it has been translated or selected; use area select first. Pages that keep their text inside iframes or closed shadow roots are not read automatically.
* WebGL canvases that can't be read back are only re-read when they move or on navigation.

## Privacy

* Text you translate is sent to Google's translation service, or to Google Cloud if you add your own key.
* **Screenshots never leave your computer.** OCR runs locally.
* English OCR is bundled. Other OCR languages are downloaded once from the jsDelivr CDN (a public model file, no page content) and cached in the browser.
* Settings (including your API key, if you entered one) and the translation cache are stored in `chrome.storage.local` on this computer. Turn off **Remember translations** to keep nothing on disk.
* The OCR language remembered per site is kept in memory only and is gone when the browser closes.
* No analytics, no telemetry, no accounts.

Full details: [PRIVACY.md](PRIVACY.md).

## Troubleshooting

* **Nothing happens.** Reload the tab. If that doesn't help, press the reload arrow on ScreenText Translate at `chrome://extensions`, then reload the tab.
* **"Translation service answered 429".** Google is throttling you. Wait a minute or add an API key under Advanced.
* **Logs.** `chrome://extensions` → ScreenText Translate → *service worker* (translation), or *Inspect views: offscreen.html* (OCR).

## Build from source

There is no build step: the repository folder is the extension (see **Install** above). To make a clean installable zip yourself you need Node.js 18 or later:

```bash
npm run check    # syntax-check every top-level .js file
npm run build    # writes dist/screentext-translate-v<version>.zip, the same file attached to each GitHub Release
```

`npm run build` also fails if `package.json` and `manifest.json` versions differ or a referenced file is missing. The zip contains only the runtime files (manifest, scripts, popup, icons, `lib/`, licences). It leaves out `tests/`, `docs/`, `scripts/` and `.github/`. The script has no dependencies.

### Publishing a release (maintainers)

Pushing a version tag does everything: the [Release workflow](.github/workflows/release.yml) builds the zip and a `SHA256SUMS` file and publishes the GitHub Release, then the [Deploy homepage workflow](.github/workflows/pages.yml) runs by itself and points the homepage's Download buttons at the new zip.

1. Make sure the version is the same in `manifest.json` and `package.json`, and that the top section of `CHANGELOG.md` has that version and today's date (change "Unreleased").
2. `npm test && npm run build` locally.
3. Merge to `master`, then tag the merge commit and push: `git tag v1.2.0 && git push origin v1.2.0`.
4. Watch the **Actions** tab. When **Release** and then **Deploy homepage** are green, `screentext-translate-v1.2.0.zip` is on the [Releases](../../releases) page (with install steps, the changelog and its SHA-256 as notes) and the homepage links to it.

The Release run refuses to publish if the tag is not on `master`, does not match `manifest.json`, has no `CHANGELOG.md` section, or a test fails. If a run fails, fix the cause and re-run it from **Actions → Release → Run workflow** with the same tag. One-time setup: **Settings → Pages → Source = GitHub Actions**. See [CONTRIBUTING.md](CONTRIBUTING.md#releasing-maintainers).

The homepage in `site/` is deployed by the **Deploy homepage** workflow. One-time setup: repository **Settings → Pages → Source = GitHub Actions**.

## Project status

The current version is in `manifest.json`; see [CHANGELOG.md](CHANGELOG.md) for what changed. Releases are distributed as a zip on [GitHub Releases](../../releases), free, with no store account or fee; unzip it and load it unpacked as described above. Publishing to a browser store is optional and not planned (a draft listing is kept in [docs/STORE_LISTING.md](docs/STORE_LISTING.md) in case that changes). The free Google endpoint it uses is unofficial and can change or throttle without notice; adding your own Cloud Translation key is the stable alternative. How that endpoint behaves under load, and the fixes it recommends, are covered in [BENCHMARKS.md](BENCHMARKS.md).

## Contributing

Bug reports, language additions and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first (dev setup, code style, tests, how to add a language) and follow the [Code of Conduct](CODE_OF_CONDUCT.md). Report security problems privately as described in [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE). Copyright (c) 2026 ScreenText Translate contributors.

## Third-party

tesseract.js and tesseract.js-core (Apache-2.0), @tesseract.js-data language models (Apache-2.0, tessdata_best). Hanken Grotesk, Newsreader and IBM Plex Mono (SIL Open Font License 1.1) in `fonts/`. Licences are in `lib/`; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
