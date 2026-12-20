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

## Neural voice (optional "Read aloud" engine)

The optional neural voice (Popup → Settings → Voice engine) runs the open
[Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) text-to-speech model on the
GPU through WebGPU. The runtime is bundled; the model weights are not (see below).

| Component | Used for | Licence | Files in `lib/tts/` |
|---|---|---|---|
| [kokoro-js](https://github.com/hexgrad/kokoro) 1.2.1 | Kokoro inference API, bundled together with the two rows below | Apache-2.0 | `kokoro.web.js`; licence text in `LICENSE-kokoro-js.txt` |
| [Transformers.js](https://github.com/huggingface/transformers.js) 3.8.1 | Model loading and tokenizer (inside `kokoro.web.js`) | Apache-2.0 | licence text in `LICENSE-transformers.js.txt` |
| [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) 1.22 | Runs the model (WebGPU / WebAssembly) | MIT | `ort-wasm-simd-threaded.jsep.mjs`, `ort-wasm-simd-threaded.jsep.wasm`; licence text in `LICENSE-onnxruntime-web.txt` |
| [phonemizer](https://github.com/xenova/phonemizer.js) 1.2.1 → [eSpeak NG](https://github.com/espeak-ng/espeak-ng) | Turns text into phonemes (inside `kokoro.web.js`) | phonemizer: Apache-2.0 (`LICENSE-phonemizer.txt`). **eSpeak NG: GPL-3.0-or-later** | compiled to WebAssembly and embedded in `kokoro.web.js` |

**Licensing note for maintainers.** eSpeak NG, which the phonemizer package embeds,
is licensed under the GPL-3.0-or-later while this project is MIT. Shipping the
neural voice therefore means shipping a GPL-licensed component inside the extension
package. Before publishing a release (especially to a store), decide whether that is
acceptable, whether the extension's own licence needs to change, or whether the
neural voice should be dropped from the package. The source of eSpeak NG is at the
link above.

The Kokoro-82M model weights (Apache-2.0) are downloaded on demand, never bundled.

## Fonts (popup)

The toolbar popup uses three typefaces, bundled in `fonts/` (Latin subsets, WOFF2) so
nothing is loaded from the network. All three are licensed under the
[SIL Open Font License 1.1](https://openfontlicense.org).

| Font | Used for | Source |
|---|---|---|
| Hanken Grotesk | Controls and body text | [Hanken Design Co.](https://github.com/marcologous/hanken-grotesk) |
| Newsreader | Headings and language names | [Production Type](https://github.com/productiontype/Newsreader) |
| IBM Plex Mono | Labels and keyboard shortcuts | [IBM](https://github.com/IBM/plex) |

## Language models downloaded at run time

OCR models for languages other than English are not bundled. They are
downloaded on first use from the jsDelivr CDN (`@tesseract.js-data/<lang>`,
tessdata_best, Apache-2.0) and cached in the browser. See [PRIVACY.md](PRIVACY.md).

If you switch on the neural voice, the Kokoro-82M model (about 326 MB,
`onnx-community/Kokoro-82M-v1.0-ONNX`, Apache-2.0) and the voice you pick are
downloaded once from huggingface.co and cached in the browser.

## Updating

When you upgrade a bundled component, replace the files in `lib/`, keep the
matching licence file next to them, and update the table above.
