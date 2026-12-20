# Benchmarking, API & Architecture Audit 01

**Project:** ScreenText Translate v1.2.0 (Chrome MV3 extension)
**Date:** 2026-12-20
**Scope:** (1) architecture and where it can break, with a focus on translation-API rate limiting; (2) local benchmarks for the translation transport, OCR, and read-aloud (TTS).
**Method:** four independent agents. One did a read-only code audit. Three ran benchmarks against the real repo code. No tracked repo file was modified by any of them.

**Hardware used for all timings:** AMD Ryzen 7 7435HS (8C/16T), 15.8 GB RAM, NVIDIA RTX 3050 Laptop (4 GB), Windows 11, Chrome 159, Node 24. Timings are for this machine. Compare the `cpu` (summed worker time) numbers when you move to another machine.

Evidence labels: **[code]** = verified in source at the cited line. **[bench]** = measured. **[inferred]** = reasoning, not tested.

---

## 1. Executive summary

| Area | Verdict |
|---|---|
| **Speed of translation** | Good. A typical page is 3-31 HTTP requests and 0.4-3.2 s wall time. Revisits cost 0 requests, including after a service-worker restart. |
| **Rate-limit safety** | **Weak.** There is no proactive pacing and the reactive brake is flimsy. Against a simulated limiter, a failing service gets 17-22x the requests that were needed. |
| **OCR** | Fast and accurate on plain text (99-100%). Poor on subtitles, tables, memes and sparse text in very large images. Heavy dense 4K pages are slow. |
| **Read-aloud (Kokoro TTS)** | Excellent on WebGPU (real-time factor 0.2-0.3, about 0.7-0.9 s to first audio when warm). **WebGPU only, with no WASM fallback**, because WASM was slower than real time on this CPU. Stopping and restarting quickly builds a backlog of up to about 20 s. |
| **Docs vs reality** | `PRIVACY.md` is out of date on OCR model hosts and on API-key behaviour. |

**What I would do first, in this order** (details in section 7):
1. Pace request starts at about 4-5 per second, and check the throttle when a job is dequeued, not when it is queued.
2. Stop retrying into a 429, and honour `Retry-After` for longer.
3. Fix the 4500/4500+20 sizing mismatch that turns many full jobs into two HTTP requests.
4. Remember a bad API key instead of trying it on every batch.
5. Add cancellation to TTS synthesis.

---

## 2. Architecture

**Components**

- `content.js`: runs in every frame (`all_frames: true`, manifest.json). Collects text, batches it, draws the overlay. Image OCR and snip run only in the top frame.
- `background.js`: the service worker (SW). Router, the translation engine (about lines 356-1075), `captureVisibleTab`, and offscreen-document management.
- `offscreen.html`: one hidden page that hosts both the Tesseract OCR worker pools (`offscreen.js`) and Kokoro TTS (`tts-offscreen.mjs`).
- `popup.js`: UI only. It makes no translation calls. `speech.js` makes no network calls.

**Flows**

- Page text: content `translate` message -> SW `translateTexts` -> cache -> in-flight dedupe -> pack into `<p i>`-wrapped HTML -> `httpJson` -> network.
- Images: content captures the viewport and crops -> SW -> offscreen Tesseract -> recognised text goes through the same translate path.

**Caches**

| Cache | Where | Limits | Survives SW restart? |
|---|---|---|---|
| Content `unitCache` | per frame, memory | cleared above 400 entries | No |
| Background L1 | SW memory | 8000 entries, LRU | No |
| Background L2 | `chrome.storage.local` | about 4 MB, `sttc1:<n>` segments, **no TTL** | Yes |
| OCR result cache | offscreen memory | 40 entries | Yes, until the offscreen page closes |
| Tesseract language data | IndexedDB | one download per language | Yes |

**State lost when the service worker restarts** [code]: `slowUntil`, `activeConn`, the request queues (`background.js:494-495`), the in-flight dedupe map, L1.

**Outbound network calls**

| # | Endpoint | Trigger |
|---|---|---|
| 1 | `translate.googleapis.com/translate_a/t?client=gtx` (unofficial) | Any translation. Packed to 4500 characters per document and 5000 per request. |
| 2 | `clients5.google.com/translate_a/t?client=dict-chrome-ex` (unofficial fallback host) | After the main host fails |
| 3 | `translate.googleapis.com/translate_a/single` | Plain-text fallback, one request per string |
| 4 | `translation.googleapis.com/language/translate/v2?key=...` (official) | Only when the user sets an API key. On failure it **silently falls back to #1-#3**. |
| 5 | `cdn.jsdelivr.net`, `unpkg.com`, `fastly.jsdelivr.net` | First use of each non-English OCR language |
| 6 | `huggingface.co` Kokoro model (326 MB) | First time the user enables the neural voice |
| 7 | `fetch(imageUrl, {credentials:'include'})` | Context-menu "translate image" |

---

## 3. Rate-limit analysis

The default path uses an **undocumented** endpoint. No quota is published and none appears in the code. Throttling is empirically per IP and shows up as HTTP 429 (sometimes an HTML "unusual traffic" page). The real thresholds are unknown. The figures below come from a **simulated** limiter, not from Google. The `dict-chrome-ex` client ID impersonates Google's own dictionary extension. That is a blocking and terms-of-service risk, and the README discloses the unofficial-endpoint use.

**What limits the request rate today** [code]
- A global cap of 6 concurrent requests, shared by all tabs and frames (`background.js:358`).
- `slowUntil` (`:494`, `:512`, `:527`). It is weak for these reasons:
  - It is checked once, before a job enters the queue (`:512`), so jobs already queued ignore it.
  - It is set only on non-final 429 retries.
  - It is a plain `let`, so it resets whenever the SW restarts.
- No requests-per-second cap, no per-minute budget, no AIMD, no circuit breaker.

**Things that help**: viewport-only translation with a 1200 px margin, in-flight dedupe across frames and tabs, a two-level cache, and a 300-block cap per flush.

### Measured request volume (local mock, no real-API load) [bench]

| Workload | HTTP requests | Peak req/s | Wall time |
|---|---|---|---|
| 300 UI strings (5 KB) | 5 | 5 | 0.54 s |
| News, 41 paragraphs (7 KB) | 3 | 3 | 0.39 s |
| Docs page, 173 paragraphs (60 KB) | 17 | 14 | 1.65 s |
| Feed, 2000 short messages (143K chars) | 31 | 13 | 3.2 s |
| Mixed 6-language page (16K chars) | **12** (about 4 would do) | 12 | 1.07 s |
| Heavy duplication (600 items, 40 distinct) | 3 | 3 | 0.44 s |
| SPA, 20 bursts over 60 s | 20 | 1 | n/a |
| Second visit, same worker or after SW restart | **0** | 0 | 35-65 ms |
| 8 tabs, same page | 3 (deduped) | | |
| 8 tabs, 8 distinct pages | 83 | 24 | 5.9 s |

Note: the client side of this benchmark is a **model** of `content.js` built with the same constants, because `content.js` needs a DOM. The backend code under test is the real `background.js`. A real-network latency calibration (10 requests, about 1 s apart) gave p50 222 ms.

### Behaviour under a limiter (assumed policy: 5 req/s burst 5, plus 60 req/min) [bench]

| Scenario | HTTP requests (needed) | 429s | Wall time | Failed units |
|---|---|---|---|---|
| Docs page, 1 tab | 21 (17) | 4 | 3.5 s | 0 |
| Feed, 1 tab | 39 (31) | 8 | 6.4 s | 0 |
| 8 distinct tabs at once | **520 (83)** | **443** | 70.5 s | 0-7 |
| Docs at 2 req/s | 45 (17) | 28 | 9.8 s | 0 |

- A single page load survives but still trips a 5 req/s limit, because 6 parallel requests go out in a burst.
- With several heavy tabs the extension **does not stay under the limit**. Peak per-minute traffic was 502 against a cap of 60.

### 429 storms (every request refused for D seconds) [bench]

| Case | Total requests | Wasted | Units abandoned |
|---|---|---|---|
| docs, 30 s | 214 | 199 | 0 |
| docs, 60 s | 347 | 330 | 0-53 |
| feed, 30 s | 456 | 427 | 0 |
| feed, 60 s | 701 | 677 | **627 of 2000** |
| feed, 60 s, with `Retry-After: 5` | 170 | 142 | 0 |

- A refusing service receives retries at 5-11 req/s (peaks of 40), which is 17-22x the needed volume.
- `Retry-After` cut storm traffic 3.5-4x. Whether Google's endpoint sends that header is **unknown**.
- Retry chain per failed job [code]: 3 attempts on the main host + 2 on the alt host (5 HTTP requests over about 3 s), and then the content script retries the job up to 4 more times at +4/8/12/16 s. That is about 25 requests per job over about 40 s. On the plain-text path a failed batch costs 18 requests.
- After 4 content retries the node is never re-registered, so it stays untranslated until a mutation or navigation [code].

### Service-worker restart [bench]
Zeroing only `slowUntil` was cheap in the test (0-10% more requests). Removing it entirely was costly (tabs8 went from 228 to 473 requests). The main cost of a restart is lost in-flight work and an empty L1 cache. The real fix is a stronger design for the throttle, not just persisting that timer.

### What-if patches (in-memory only, repo untouched) [bench]

| Variant | docs requests (429s) | tabs8 requests (429s) | Cost |
|---|---|---|---|
| as is | 23 (5) | 589 (512) | n/a |
| check `slowUntil` at dequeue | 22 (4) | 407 (331) | none |
| + 220 ms spacing between starts | **18 (0)** | 165 (82) | docs +2.4 s |
| + 1100 ms spacing | 18 (0) | **83 (0)** | tabs8 takes 90 s |

Pacing is what removes the 429s. A 220 ms gap (about 4.5 req/s) eliminates them for single pages. Only about 1 req/s avoids them on 8 heavy tabs under a 60 per minute window.

### Request-amplification paths

1. **Job-size mismatch** [code]: content sizes a job at 4500 characters counting only fragment text (`content.js:384`). The SW counts 20 extra characters per item against `PACK_CHARS = 4500` (`background.js:853`). A full content job therefore spills into a second tiny group and a second HTTP request. This is a likely 30-45% request overhead on large pages [inferred from code, consistent with the 17-request docs result].
2. **Language switch**: every active tab and frame restarts on `storage.onChanged` (`content.js:2829-2849`), causing a whole-page retranslation per tab at once.
3. **One failure discards sibling successes**: `Promise.all` in `translatePacked` rejects and nothing is cached for the requests that did succeed [code, `background.js:879`].
4. **No cancellation in the SW**: queued and in-flight requests continue after a language change or navigation. Only content drops the results.
5. **Bad API key** [bench]: not remembered, so every batch tries the key, then the free path. Traffic doubles (403) or triples (429 or 5xx): 36 and 54 requests against 17 needed.
6. **Mixed-language pages** [bench]: about 3x the requests, because unchanged items are re-sent.
7. **Live DOM**: any changed string is a cache miss. A countdown or ticker can create a job per flush. The arithmetic ceiling is about 480 req/min per frame (flushes are at least 120 ms apart) [inferred]. Real pages are far lower.
8. **Frames and tabs** [inferred]: each frame runs its own queue. Unique ad or embed text is not deduplicated.
9. **Selection translate has no length cap** [code]: select-all on a 200 KB page queues 40+ high-priority requests.
10. **Selection and OCR cache keys differ** (`sl='fr'` vs `'auto'`), so the same string is cached twice [code].

### Worst-case estimates
The theoretical ceiling is 6 connections x (60 / latency): about 1200 req/min at 300 ms latency [inferred]. A realistic heavy burst (infinite scroll, 3 tabs, a language switch) is about 100-300 req/min [inferred]. A failure storm produces about 60 requests in a few seconds, then about 25 per job over 40 s [bench + code].

---

## 4. OCR benchmark (Tesseract.js in `offscreen.js`)

**Existing suite, 17 cases (sum of warm times):**

| Cores (pool/jobs) | Sum warm | Dense 1900x1250 spread page |
|---|---|---|
| 2 (1/1) | 37.9 s | 7.5 s |
| 4 (3/2) | 22.2 s | 4.2 s |
| 8 (5/2) | 14.2 s | 1.9 s |

Weighted accuracy was 99.4% at every core count. Cache hits take 14-110 ms.

**Own test set (39 generated images, warm median at pool size 5):**

| Case | Warm | Accuracy |
|---|---|---|
| News page, 11 px, with sidebar | 2.7 s | 99.6% |
| Legal text, 1080p, 2 columns | 4.4 s | 92.1% |
| Table, 6 columns x 15 rows | 0.7 s | **40.3%** |
| Subtitles, outlined, busy background | 4.8 s | **63.0%** |
| Subtitles, shadow only | 4.4 s | **49.0%** |
| Meme 480x480, low JPEG quality | 1.9 s | 75.7% |
| Low-contrast grey text | 0.3 s | 100% |
| Phone chat, 3x | 0.7 s | 90.8% |
| 4K dense, 35k characters | 13.6 s | 99.8% |
| 4K at 2x DPI | 5.0 s | 100% |
| Tiny 200x60 snip | 0.08-0.18 s | 100% (stray border glyphs on one) |
| Dark-mode settings page | 0.9 s | 98.3% (red text lost) |
| ES/FR/DE/IT/PT/RU, 900x520 | 0.7-1.4 s | 99.8-100% |
| Japanese / Chinese | 1.2 / 0.9 s | 98.9% / 99.3% |

**Findings**
- **Cost follows text amount, not megapixels:** about 2.1-2.2 s of summed worker time per 1000 characters, or about 0.55 s of wall time per 1000 characters on a full page at pool size 5.
- **Worker scaling:** roughly linear to 3 workers, then +20-25% per extra worker. A dense 4K page takes 129 s with 1 worker and 13.6-15 s with 5-6. Low-memory devices (deviceMemory 2-4 GB) run 3-7x slower.
- **Concurrency adds no throughput.** 10 images at once all succeeded (0 failures), but at most 2 run at a time, so the last one finishes in about 20-26 s for a 10-image page of regular size and up to 54 s for ten 4K images.
- **Cold start:** the first image after launch is about 2.7 s slower than warm. Language switches cost +1.2-2.2 s because the idle pool is killed and respawned. Prewarming brought pool-ready to about 1.2 s.
- **Memory:** about 58 MB per idle worker. Peaks were 1.2-2.0 GB private (2.26 GB for ten concurrent 4K images on a cold start). Memory is not released after a large image until a language switch kills the pool.
- **Breakpoints:**
  - Sparse small text in a huge canvas: 321 characters at 16 px on 3840x2160 scored **42.8%** (the same text at 1080p scored 100%). The cause is probably the scale factor; **not traced**.
  - Timeout headroom: `OCR_TIMEOUT_MS` is 200 s at 2 cores or fewer. A dense 4K image took 127-134 s on one worker here. A machine about 1.6x slower would time out [inferred, not provoked].
  - Dense two-column 1080p: 92%, with duplicated or misplaced chunks near tile joins (not fully diagnosed).
- **Caveats:** the images are synthetic (Chrome renders plus blur, noise and JPEG), not real photos. Idle CPU was 20-27% from another agent during part of the run, and the third launch was 30-35% slower on heavy cases. The medians and ranges account for this, but the contention is not isolated.

---

## 5. Read-aloud benchmark (`speech.js` + Kokoro TTS)

**Text pipeline** (`speech.js`, Node, clean CPU) [bench]
- Linear, about 0.3 ms per KB: a 20 KB article is chunked in 7-10 ms and a 199 KB text in about 63 ms. The chunker is never the bottleneck. No characters were lost.
- Mis-splits seen: "Dr. J. R. R. | Tolkien", "p. | 45", "vs. | 5.00 EUR"; leftovers after URL removal ("Visit. now.", "( )"); a dangling opening quote in Japanese; mixed-language text merged into one chunk with one language tag; punctuation-free CJK cut at exactly 70 characters.

**Synthesis** (real extension, WebGPU) [bench]

| Metric | Result |
|---|---|
| Cold load (model cached) | 8.4-11.7 s (optimistic: the profile had a warm shader cache) |
| Warm reload (offscreen recreated) | 5.3-7.3 s |
| 36 chars / 109 chars / about 250 chars | 0.54 s / 1.35 s / 5.5 s (real-time factor 0.22 / 0.18 / 0.33) |
| Time to first audio, warm | 0.58-1.64 s (median about 0.66-0.89) |
| Time to first audio, cold | 9.1-11.7 s |
| Full 20 KB article (22.5 min of audio) | 311 s, RTF 0.23, 0 errors |
| Underruns | none in 9 warm runs or a 240 s sustained read |
| Memory | about 1.7-2.1 GB Chrome working set, flat, no leak found |

**WASM vs WebGPU** (same model and page) [bench]

| | WASM | WebGPU |
|---|---|---|
| Short / medium / long | 3.3 / 10.5 / 23 s | 0.57 / 1.25 / 4.5 s |
| Real-time factor | **1.35-1.4 (slower than real time)** | 0.17-0.29 |

The code hard-codes `device: 'webgpu'` with no WASM fallback. Without WebGPU the user gets an error and a browser voice. The extension page is not cross-origin-isolated, so WASM there would probably be single-threaded and slower still [inferred]. Neural voices are **English only**. Other languages use the browser's `speechSynthesis`, which was **not benchmarked**.

**Where it breaks**
- **No cancellation in `synth()`** (`tts-offscreen.mjs`). Each start/stop cycle leaves about 3 queued clips that still run. After N quick cycles a fresh request waits about 1.6 s per cycle: 5.3 s at N=3, 10 s at N=6, 20 s at N=12. An earlier run measured 21.8 s.
- Non-English text detected as `en` produces long garbage audio. For example, 28 Arabic characters gave 20 s of audio.
- Empty text gives a 0.48 s blip instead of an error. A digit-only string of 88 characters produced 22.7 s of audio.
- The offscreen document closes after about 10 minutes idle (660 s measured). A read paused longer than that pays a 6-7 s reload on resume.
- One accidental real download of the model happened during the TTS benchmark (326 MB, one time, from huggingface.co). It is disclosed here for completeness.

---

## 6. Other break points and doc mismatches

**Failure handling** [bench + code]
- A captive-portal HTML 200 or an empty 200 body makes `r.json()` throw. It is retried as transient (5 requests per batch), and the user sees the raw message (`Unexpected token '<'...`) because `netFriendly` does not map `SyntaxError`.
- Only 429 sets `slowUntil`. Captive portals, empty bodies and 5xx do not.
- An endpoint format change throws "bad shape" or "mismatch", goes to the alt host, and then fails. With no API key there is no non-Google fallback.
- The SW has no keepalive during translation (OCR and TTS have one) [code].
- There are no tests for the 429, retry or `slowUntil` paths.
- `chrome.storage.local` is read in full (`get(null)`) at every SW start, and the L2 cache flushes every 2.5 s while active. There is no `unlimitedStorage`.

**Documentation vs the code**
- `PRIVACY.md` (line 19) says OCR language data comes from jsDelivr. `offscreen.js:14-16` also uses `unpkg.com` and `fastly.jsdelivr.net`. The README and store listing repeat the claim per the audit; I did not re-check those two.
- `PRIVACY.md` says the API key is used instead of the free endpoint. In fact any key failure silently falls back to it (`background.js:603` per the audit).
- The context-menu image fetch (`background.js:266`, with credentials) is not listed in `PRIVACY.md`.
- The settings object, including the API key, is loaded into every content script in every frame [per the audit, `content.js:55-60`].

---

## 7. Recommendations

**P0: the rate limit**
1. **Pace request starts.** Add a minimum gap of about 220 ms (about 4.5 req/s) in `schedule`/`pump` (`background.js:497-507`), and check `slowUntil` when a job is **dequeued**. Measured effect: 0 429s on single pages, +2.4 s on a 60 KB page. Effort about 1-2 h.
2. **Stop retrying into a 429.** On a 429, skip the alt host and the per-item singles. Back off 30-60 s after repeated 429s, honour a longer `Retry-After`, and tell the user. Persist the "blocked until" time in `chrome.storage.session`. Effort about 1 h.
3. **Fix the sizing mismatch**: lower the content `REQ_CHARS` to about 3500 (`content.js:384`), or make the SW count the +20 per item. Effort about 10 min. Should cut a large share of requests on big pages.
4. **Remember a bad API key.** On 400/403, disable the key path for about 10 minutes and surface an error. Move the key out of the URL into the `x-goog-api-key` header. Effort about 30 min.

**P1**
5. Use `Promise.allSettled` in `translatePacked` and cache the successes (`background.js:879`).
6. Cancel SW work by tab and epoch on language change or navigation. Debounce `restart()` on language change.
7. Cap work per frame and tab per minute, so countdown or ticker text cannot spin up a job per flush.
8. Map JSON-parse and HTML responses to a clear "blocked or captive portal" error, and set a throttle for them too.
9. **TTS:** add cancellation to `synth()` so a stop clears the queued clips. Consider a WASM or browser-voice fallback when WebGPU is missing.
10. Fix `PRIVACY.md`, the README and the store listing for the points in section 6.

**P2**
11. Re-register nodes whose retries were exhausted once the throttle clears, or offer a "retry failed text" action.
12. Share cache keys between OCR and page text (`content.js:169-173`).
13. Add a keepalive for long translate calls.
14. Add tests for 429, `slowUntil` and the retry chain. `tests/overlay/bgharness.js` is the nearest harness, and the transport bench in `D:/tmp/stt-bench-translate/` can seed them.
15. Investigate the OCR sparse-text-in-4K scale choice, table handling and subtitle handling. Fixing the first would be cheap if the cause is the scale factor.
16. Do not send the API key to content scripts.

---

## 8. Limits of this audit

- **No real rate-limit data.** Google's actual thresholds for the gtx endpoint are unknown. The 429 numbers come from a simulated limiter whose policy (5 req/s, 60 req/min) was **assumed**. Treat them as relative evidence for how the code behaves, not as predictions of when Google will block you.
- **Translation client is modelled.** Request volumes assume `content.js` batching behaves like the model (same constants). Real pages and the real DOM may differ. Chrome's own network stack was not used, and neither was Chrome's real language detector (a stub was used).
- **Synthetic data.** All workloads and images were generated for this audit. They are realistic but not scraped from real sites.
- **Single machine, light contention.** One laptop. The OCR and TTS runs overlapped partly with other load, so spreads are reported.
- **Not tested:** browser-voice TTS for non-English, the existing `npm run test:speech`, the OCR 4-minute idle kill, TTS with only one clip buffered during a forced offscreen close, SW kill inside the cache-save window.
- The audit's line references were spot-checked for `PACK_CHARS`/`REQ_CHARS`, `slowUntil` and the OCR mirror list. The rest are as reported by the audit agent.

## 9. Raw data and scripts (outside the repo, in `D:/tmp/`)

- `stt-bench-translate/` (results JSON, scripts, calibration)
- `stt-bench-ocr/` (raw results, generated images, scripts)
- `stt-bench-tts/` (results JSON, scripts, local model copy)
- `stt-e2e/` (puppeteer-core install and downloaded OCR language data)
