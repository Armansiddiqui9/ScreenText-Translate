# Privacy policy

ScreenText Translate has no server, no accounts and no analytics. This page
says exactly what the extension does with your data.

## What leaves your computer

* **Text to translate.** The text you ask to translate (page text, a selection,
  or text recognised from an image) is sent over HTTPS to Google's translation
  service. By default this is Google Translate's free web endpoint
  (`translate.googleapis.com`, with `clients5.google.com` as a fallback host).
  If you paste your own Google Cloud Translation API key in the popup
  (Advanced), the text goes to the official Cloud Translation API
  (`translation.googleapis.com`) together with your key instead. Each request
  also carries the source and target language codes. Google handles that data
  under its own terms and privacy policy.
* **OCR language models.** English OCR is bundled. For other languages the
  extension downloads a public language model file (`.traineddata.gz`) from the
  jsDelivr CDN (`cdn.jsdelivr.net`) the first time you use that language. The
  request contains no page content, but the CDN can see your IP address and
  which language file you asked for.
* **Neural voice (only if you switch it on).** The first time, the extension downloads the Kokoro voice model (about 326 MB) and the voice you pick from `huggingface.co` (and the CDN it redirects to). The request contains no page content; the host can see your IP address and which files you asked for. After that the voice runs entirely on your graphics card: the text you read is never sent anywhere for it. **Remove** in the popup deletes the downloaded model.
* **Listen and Read aloud.** Both use the browser's built-in speech synthesis. The extension sends nothing for them, but some browser voices (for example Chrome's Google voices and Edge's "Natural" voices) are provided by a remote service that the browser, not this extension, contacts with the text being read. Turn on **Offline voices only** in the popup (Settings → Voice) to never use those voices.

Nothing else is sent. There is no telemetry, crash reporting or advertising.

## What stays on your computer

* **Screenshots never leave your computer.** To read text in images, the
  extension captures the visible tab, crops the image and runs OCR locally
  (Tesseract compiled to WebAssembly, in an offscreen document). Only the
  recognised text is later sent for translation, as described above.
* **Settings** (target and source language, toggles, the voice and speed you picked, the sites you chose to
  always translate, and your API key if you entered one) are stored in
  `chrome.storage.local`.
* **Translation cache (optional).** With **Remember translations** on (the
  default), translated text is cached in `chrome.storage.local`, up to about
  4 MB, so pages you revisit load instantly. Turn the setting off in the popup
  and the cache is deleted and nothing is kept on disk.
* **OCR language memory.** The OCR language that worked for a site is kept in
  `chrome.storage.session` (memory only) and is gone when the browser closes.
  The same storage records which tabs currently have translation switched on, and
  where **Read aloud** stopped on a page (a short fingerprint of the sentence, not the text).
* **OCR language models** downloaded for other languages are kept in the
  browser's IndexedDB, and recent OCR results are kept in memory only.

Removing the extension deletes all of this.

## Permissions

The extension asks for access to all websites so it can read and replace text
on pages you choose to translate and capture the visible tab for OCR. See
[docs/STORE_LISTING.md](docs/STORE_LISTING.md) for a permission-by-permission
explanation.

## Changes

Changes to this policy are listed in [CHANGELOG.md](CHANGELOG.md).
