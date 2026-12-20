# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
Mixed, general audience (confirmed as "mixed / other"; no single persona chosen). People who run into text they can't read: foreign web pages, and text locked inside images, screenshots, canvases, scanned pages and paused video frames. They want to understand it and move on; they are not professional translators. Book and scan readers are a quiet specialty, not the headline audience. [inferred from the repo: non-technical installers who load an unpacked extension from a zip, so install and first-run clarity matter.]

## Product Purpose
Translate everything visible on screen, not only the DOM text. A Chrome (Manifest V3) extension that translates page text in place and reads text inside images with on-device OCR, painting the translation over the original. It also reads text aloud (browser voices, or an optional on-GPU neural voice). Success is that the visitor reads the page or picture in their own language without configuring anything or giving up their data.

## Positioning
Presented as an all-purpose translator that is secretly specialized for books. Do not label or market it as a "book translator". Mechanism no neighbor could truthfully copy: it reads pixels locally (screenshots never leave the computer, no API key, no account), and it rebuilds real paragraphs in reading order across two-page spreads, so scans and books translate as sentences, not fragments. Free and open source (MIT).

## Operating Context
- Surfaces are the toolbar popup, in-page UI (result card, area-select overlay, read-aloud player, translated-image labels), and the README/install docs. No marketing site is planned.
- Triggered by toolbar popup, shortcuts (Alt+T page, Alt+Shift+S area select, Alt+R read aloud) and right-click menu items.
- Runs on arbitrary third-party pages, so in-page UI must coexist with unknown host styles.
- Distributed as a free zip on GitHub Releases, installed via "Load unpacked" in Chromium browsers (version 116 or later). The Chrome Web Store is optional and not part of the plan.

## Capabilities and Constraints
- Page text translated in place with inline formatting kept; shadow DOM, iframes, infinite scroll and SPAs covered.
- OCR (bundled Tesseract/WASM, English bundled, other languages download once) for images, scans, canvases and video frames; two-page-spread paragraph rebuilding; page-flip detection with cache.
- Translation via Google's free web endpoint; optional user-supplied Google Cloud Translation API key under Advanced.
- Read aloud: browser voices by default; optional Neural voice (Kokoro, about 326 MB, WebGPU, English).
- Privacy: no server, accounts, analytics or telemetry; only text to translate leaves the device (see PRIVACY.md).
- Popup settings: From/To language, Page text, Text in images, Original on hover, Keep going across pages, Remember translations, Image text language, Voice, Advanced.
- Codebase is plain JS (no framework or build step beyond zip packaging); popup is popup.html/popup.css/popup.js.

## Brand Commitments
- Name: "ScreenText Translate".
- Voice in existing copy is plain, direct and factual, with no hype. Keep that voice.
- Existing assets: icons in `icons/`, screenshots in `docs/screenshots/` (light-only popup and result card).

## Evidence on Hand
README.md, PRIVACY.md, docs/STORE_LISTING.md, docs/INSTALL.md, CHANGELOG.md, docs/screenshots/, THIRD_PARTY_NOTICES.md. No testimonials, user counts, store ratings or benchmarks exist; do not fabricate them.

## Product Principles
1. All-purpose on the surface, book-grade underneath: never narrow the pitch to books, but never degrade scan and reading-order fidelity.
2. Local and private by default: say plainly what leaves the device (translation text only) and never imply otherwise.
3. Works without setup: no key, no account; advanced options stay out of the first-run path.
4. Stay out of the way on someone else's page: in-page UI must be quiet, reversible (original always one hover or keypress away) and safe on any host page.
5. Plain words over claims: copy states what happens, with no marketing superlatives.
