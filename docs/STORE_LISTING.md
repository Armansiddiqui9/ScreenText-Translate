# Store listing draft (Chrome Web Store / Edge Add-ons)

> Store publishing is optional and not required: releases are distributed free as a zip on GitHub Releases.

Copy these texts into the store dashboards. Keep them in sync with `README.md`,
`PRIVACY.md` and `manifest.json`.

## Name

ScreenText Translate

## Category

Productivity (Chrome Web Store) / Productivity (Edge Add-ons)

## Short description (max 132 characters)

Translate page text and the text inside images, scans and video frames. Built-in OCR, no API key needed.

## Single purpose statement

ScreenText Translate translates the text you can see on screen, both text on web pages and
text inside images, scans, canvases and video frames (read with built-in OCR), into the
language you choose.

## Long description

Translate everything you can see.

ScreenText Translate translates page text and also the text inside pictures: scanned book
pages, screenshots, canvases, comics, slides and paused videos. OCR runs on your computer
with the bundled Tesseract engine, and you do not need an API key.

WHAT IT DOES
- Page text: translates every paragraph in place. Links, bold and italics stay attached to
  the right words because each paragraph is translated with its formatting. Works with
  shadow DOM, iframes, infinite scroll and single-page apps.
- Text in images: captures the visible tab, reads the text locally and paints the
  translation over the original, matched to the background colour and font size.
- Books and scans: rebuilds paragraphs in reading order across columns and two-page
  spreads, so a sentence that crosses a page is translated as one sentence.
- Scrolling: translated text stays put; only newly revealed text is read.
- Area select: press Alt+Shift+S and drag over anything on screen (a video frame, a PDF, a
  photo) to get a translation card.
- Right-click actions for a selection, an image or the whole page, and Alt+T to translate or
  restore the page.
- Hover over translated text to see the original.
- Read aloud: press Alt+R to hear the selected text, or the text on the screen, in the most natural
  voice your browser has. Pause and resume where you stopped, follow along with the highlighted
  sentence, choose the voice and speed (or offline voices only). Uses the browser's own voices.
- Remembers translations across browser restarts (can be switched off).

TRANSLATION QUALITY
Whole paragraphs are sent together, so the translator sees the surrounding sentences and
produces more natural results than line-by-line translation.

PRIVACY
- Screenshots never leave your computer. OCR runs locally.
- Only the text you translate is sent to Google's translation service.
- No accounts, no analytics, no tracking.
- English OCR is bundled. Other OCR languages are downloaded once from a public CDN and cached.
- Optional: use your own Google Cloud Translation API key if the free endpoint throttles you.

OPEN SOURCE
Released under the MIT licence. Source code, issues and privacy policy are in the project
repository.

LIMITS
Chrome does not allow extensions on chrome:// pages, the Chrome Web Store or its built-in PDF
viewer (use area select for PDFs). OCR reads pixels, so stylised, tiny, rotated or very
low-contrast text can be missed.

## Permission justifications

| Permission | Why it is needed |
|---|---|
| `activeTab` | Lets the extension act on the tab you invoked it on (toolbar icon, shortcut or context menu), including capturing that tab's visible area for OCR, without waiting for broader host access. |
| `scripting` | Injects the content script into tabs that were already open when the extension was installed or reloaded, so the popup works without reloading the page. |
| `storage` | Saves your settings (languages, toggles, per-site "Always translate", optional API key) and the optional translation cache in `chrome.storage.local`. Session-only data (which tabs are translated, the OCR language that worked per site) goes in `chrome.storage.session`. |
| `offscreen` | OCR needs Web Workers and WebAssembly, which a service worker cannot host. An offscreen document runs the Tesseract worker pool locally. |
| `contextMenus` | Adds the right-click entries: translate / restore page, translate selected text, translate text in an image, select an area to translate. |
| `<all_urls>` (host permission and content script match) | Translation must work on any site the user visits, including inside frames, so the content script is registered for all pages. It only reads and replaces text when translation is on for that tab or site, and it is needed to capture the visible tab for OCR. Translation requests go to Google's translation endpoints; OCR language models come from `cdn.jsdelivr.net`. |

The extension keeps its code self-contained: no remotely hosted code is executed. Downloaded
OCR language files are data (`.traineddata.gz`), not scripts. The extension-page CSP
includes `'wasm-unsafe-eval'` only because the bundled Tesseract engine is WebAssembly.

## Data use disclosures (Chrome Web Store "Privacy practices" tab)

Data types the extension handles:

| Category | Collected? | Notes |
|---|---|---|
| Personally identifiable information | No | |
| Health information | No | |
| Financial and payment information | No | |
| Authentication information | Optional | Only a Google Cloud API key if the user pastes one. Stored locally, sent only to Google's API. |
| Personal communications | No (see website content) | |
| Location | No | |
| Web history | No | |
| User activity | No | No clicks, keystrokes or browsing activity are recorded or sent. |
| Website content | Yes, user-initiated | The text the user chooses to translate (page text, a selection, or text recognised from an image) is sent to Google's translation service to produce the translation. Screenshots and image data are never sent. |

Certifications to tick:

- I do not sell or transfer user data to third parties, outside of the approved use cases.
  (Sending text to Google's translation service is the core, user-requested function.)
- I do not use or transfer user data for purposes that are unrelated to the item's single purpose.
- I do not use or transfer user data to determine creditworthiness or for lending purposes.

Privacy policy URL: the rendered `PRIVACY.md` in the repository
(for example `https://github.com/<owner>/<repo>/blob/main/PRIVACY.md`).

## Assets checklist

- Icon 128x128: `icons/icon128.png`
- Screenshots (1280x800 or 640x400): capture from the real extension; the files in
  `docs/screenshots/` show the popup and result card.
- Small promo tile 440x280 (optional but recommended).
- Support URL: the repository's issue tracker.
