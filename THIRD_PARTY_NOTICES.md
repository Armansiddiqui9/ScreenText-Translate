# Third-party notices

ScreenText Translate itself is released under the [MIT License](LICENSE). It
bundles the following third-party components, which keep their own licences.
All of them live in `lib/`.

| Component | Used for | Licence | Files in `lib/` |
|---|---|---|---|
| [tesseract.js](https://github.com/naptha/tesseract.js) | OCR engine API and worker | Apache-2.0 | `tesseract.min.js`, `worker.min.js`; licence text in `LICENSE-tesseract.js.txt`; notices for the small libraries embedded in the bundles (regenerator-runtime, buffer, ieee754, zlib.js, … — MIT/BSD) in `tesseract.min.js.LICENSE.txt` and `worker.min.js.LICENSE.txt` (from tesseract.js 5.1.1) |
| [tesseract.js-core](https://github.com/naptha/tesseract.js-core) | Tesseract compiled to WebAssembly | Apache-2.0 | `core/tesseract-core-lstm.wasm.js`, `core/tesseract-core-simd-lstm.wasm.js`; licence text in `LICENSE-tesseract.js-core.txt` |
| [@tesseract.js-data/eng](https://github.com/naptha/tessdata) (tessdata_best, English) | Bundled English OCR model | Apache-2.0 | `lang/eng.traineddata.gz`; covered by the same Apache-2.0 text (see `LICENSE-tesseract.js.txt`) |

Tesseract OCR itself (the engine compiled into tesseract.js-core) is
Apache-2.0 licensed by its authors. The minified bundles in `lib/` also embed
small third-party dependencies of tesseract.js under permissive licences; see
the tesseract.js repository for their notices.

## Language models downloaded at run time

OCR models for languages other than English are not bundled. They are
downloaded on first use from the jsDelivr CDN (`@tesseract.js-data/<lang>`,
tessdata_best, Apache-2.0) and cached in the browser. See [PRIVACY.md](PRIVACY.md).

## Updating

When you upgrade a bundled component, replace the files in `lib/`, keep the
matching licence file next to them, and update the table above.
