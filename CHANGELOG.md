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

### Changed
- Faster OCR: the engine warms up when translation is switched on, uses a worker pool
  sized to the CPU, reads each image once at the scale Tesseract prefers, cuts pages into
  tiles that are read in parallel (cuts fall on blank rows), and caches recent results by
  image content.
- Up to 6 translation requests run at once; text on screen goes first and identical
  requests are merged.
- Redesigned popup and result card, with light and dark themes.
- Added project documentation for open-source release: MIT licence, third-party notices,
  contributing guide, code of conduct, security and privacy policies, store listing draft,
  issue and pull request templates, a CI check and a zero-dependency zip build script.

## [1.1.0]

Previous release.
