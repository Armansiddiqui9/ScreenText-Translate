# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project follows
[Semantic Versioning](https://semver.org/).

## [1.2.0] - Unreleased

### Added
- Context-preserving translation. Consecutive paragraphs are sent together as marked-up
  HTML (`html` mode), so the translator sees the surrounding sentences, and inline links,
  bold and italics stay attached to the right translated words. Damaged markers fall back
  to one-by-one requests so a translation never lands in the wrong place.
- Paragraph reconstruction for scans and images. Lines are regrouped into real paragraphs
  in reading order across OCR tile cuts, columns and two-page spreads, with hyphenated
  words rejoined and running headers read separately.
- Overlay layout engine. Translations are laid out inside their own column, never run into
  the next paragraph, share one body font size per page, and shrink gracefully when a
  translation is longer than the original.
- Incremental scroll. Text that is already translated stays put and only newly revealed
  text is read, with no flicker or re-reading.
- Persistent translation cache across browser restarts, with a **Remember translations**
  toggle in the popup. Turning it off deletes the cache.
- OCR language memory per site for the browser session, so the "wrong language, read
  again" step happens at most once per site.
- **Read aloud** (<kbd>Alt</kbd>+<kbd>R</kbd>, popup button, right-click menu): reads the
  selection or the text on the screen in the most natural voice installed for the language,
  one sentence at a time, with the sentence highlighted and the page following along.
  Pause/resume and skip, speed control, and a position that is remembered: the next read on
  the same page (or the same result card) continues where you stopped. Each block is read
  with a voice for its own language; hidden text, menus, buttons and code are skipped.
- **Neural voice** (optional): a local AI voice (Kokoro-82M, English) that runs on the GPU through
  WebGPU: no API key, nothing sent anywhere, one-time ~326 MB model download with progress and
  a Remove button. Sentences are synthesised ahead of the voice (no gaps), pause/resume is exact,
  and it falls back to a browser voice by itself if the engine or the GPU is not available.
- Read aloud on translated pictures: the translated labels are read (book order, running heads
  skipped) and highlighted, instead of whatever text the page holds under the picture.
- Voice settings in the popup: voice per language with preview, speed, and
  **Offline voices only**.

### Changed
- The result card's **Listen** button now pauses, resumes and restarts instead of only
  starting and cancelling, highlights the sentence being read, and handles long text (Chrome
  silently cut long utterances off after about 15 seconds).
- Faster OCR: the engine warms up when translation is switched on, uses a worker pool
  sized to the CPU, reads each image once at the scale Tesseract prefers, cuts pages into
  tiles that are read in parallel (cuts fall on blank rows), and caches recent results by
  image content.
- Up to 6 translation requests run at once; text on screen goes first and identical
  requests are merged.
- Redesigned popup, result card, read-aloud player and area-select overlay in the same dark
  look as the homepage (near-black surfaces, one mint accent, pixel-notched corners). The
  popup bundles its fonts (Hanken Grotesk, Newsreader, IBM Plex Mono) in `fonts/`. The light
  theme is gone: the UI is dark only.
- The popup's Settings are shorter: the voice options moved into their own **Read aloud** fold.
- The status line in the popup fades in when it changes.
- Added project documentation for open-source release: MIT licence, third-party notices,
  contributing guide, code of conduct, security and privacy policies, store listing draft,
  issue and pull request templates, a CI check and a zero-dependency zip build script.

### Fixed
- The busy indicator on the popup's main button was drawn wrongly because two styles shared
  one class name.
- Closing the result card while a translation was still running let it pop back up when the
  answer arrived. Closing the card, or starting something else, now cancels the pending result.
- A selection translation that came back incomplete no longer breaks the card, and the error
  now says what to try.
- The read-aloud player no longer flashes "Paused" before the voice has started.
- The language list's search icon was hidden behind the search box.

## [1.1.0]

Previous release.
