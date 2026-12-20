// Hosts the Tesseract OCR engine. Language data is cached in IndexedDB so each language downloads once.
//
// Pipeline for one image (all coordinates in the result are INPUT image pixels, scaling is internal):
//   1. analyze()      small grayscale/edge copy -> columns (two-page spreads), text-row runs, line pitch
//   2. planTiles()    pick ONE scale so a text line is ~38 px, cut columns into bands at blank rows so every
//                     worker has work, and give running headers / page numbers their own single-line tile
//   3. readTiles()    recognise all tiles in parallel on a pool of workers
//   4. buildParagraphs()  rebuild paragraphs in reading order from the *lines* (not Tesseract's paragraph
//                     split): columns, indent/gap rules, tile-cut and column-to-column continuation, roles
// Results are cached (LRU, keyed by a hash of the image bytes + language), so flipping back is instant.
const LOCAL_LANGS = { eng: 'lib/lang/eng.traineddata.gz' }; // bundled, works offline
// Same file on three independent hosts, tried in order (a corporate proxy or a region may block one of them).
const MIRRORS = [
  (c) => `https://cdn.jsdelivr.net/npm/@tesseract.js-data/${c}@1.0.0/4.0.0_best_int/${c}.traineddata.gz`,
  (c) => `https://unpkg.com/@tesseract.js-data/${c}@1.0.0/4.0.0_best_int/${c}.traineddata.gz`,
  (c) => `https://fastly.jsdelivr.net/npm/@tesseract.js-data/${c}@1.0.0/4.0.0_best_int/${c}.traineddata.gz`
];
const FETCH_TIMEOUT_MS = 35000; // per mirror
// Sizing adapts to the machine. Each tesseract worker (wasm heap + model + working images) costs ~150-250 MB.
const CORES = navigator.hardwareConcurrency || 4;
const MEM_GB = navigator.deviceMemory || 4; // Chrome reports 0.25..8 (8 means "8 or more"); missing in some forks -> assume 4
const LOW_MEM = MEM_GB <= 4;
const WORKER_MB = 200;
const MEM_WORKERS = Math.max(1, Math.floor((MEM_GB * 1024 * 0.12) / WORKER_MB) + (MEM_GB >= 8 ? 1 : 0)); // ~12% of RAM
const POOL_SIZE = Math.max(1, Math.min(6, CORES - 1, MEM_WORKERS)); // workers per language pool (2 cores -> 1, 4 GB -> 2, 8+ GB -> 5)
const MAX_TOTAL_WORKERS = POOL_SIZE; // all pools together (a second language replaces idle pools)
const MAX_JOBS = LOW_MEM || CORES <= 2 ? 1 : 2; // images processed at once (their tiles share the pool)
const IDLE_MS = LOW_MEM ? 90 * 1000 : 4 * 60 * 1000; // idle pools are terminated, which frees their memory
const CLOSE_MS = LOW_MEM ? 5 * 60 * 1000 : 10 * 60 * 1000; // with no pools and no work for this long the whole offscreen page is closed
const OCR_TIMEOUT_MS = LOW_MEM || CORES <= 2 ? 200000 : 150000; // first use may include a language download, so this is generous
const CACHE_MAX = 40;
const TARGET_PITCH = 30; // small / blurry text is enlarged to this baseline-to-baseline distance (the net rescales lines to ~36 px itself; measured: 28-32 read as well as 38 but cost 15-25% less)
const SHRINK_PITCH = 28; // text bigger than ~32 px is shrunk to this: time grows with pixels, accuracy does not
const PIXEL_BUDGET = LOW_MEM ? 6e6 : 9e6; // total pixels handed to Tesseract per image
const HEAVY_LANG = /chi_|jpn|kor|\+/; // big models / several models in one worker: fewer workers on low-memory machines
const PAD = 12; // blank border added around every tile
const MIN_SCALE = 0.5; // large type is shrunk (never below this) to save time
const MAX_PARA = 1200; // longest paragraph (characters) that is returned as one piece
const MIN_TILE_LINES = 4; // a tile is never cut thinner than this many text rows
const CJK = /[぀-ヿ㐀-鿿가-힯฀-๿]/;

/* ───────────── language data cache (IndexedDB, shared with tesseract.js) ───────────── */
// If IndexedDB is unusable (blocked, private/guest profile, quota exceeded), language data is kept in memory instead
// (memLang) and handed to each worker directly, so OCR still works; it is just downloaded again after a restart.
let dbP = null;
const memLang = new Map(); // code -> Uint8Array (gzip bytes)
function idb() {
  if (!dbP) {
    dbP = new Promise((res, rej) => {
      const r = indexedDB.open('keyval-store');
      r.onupgradeneeded = () => r.result.createObjectStore('keyval');
      r.onsuccess = () => {
        const db = r.result;
        db.onversionchange = () => { db.close(); dbP = null; };
        res(db);
      };
      r.onerror = () => rej(r.error || new Error('IndexedDB error'));
      r.onblocked = () => rej(new Error('IndexedDB blocked'));
    });
    dbP.catch(() => { dbP = null; });
  }
  return dbP;
}
async function idbGet(k) {
  const db = await idb();
  return new Promise((res, rej) => {
    const q = db.transaction('keyval', 'readonly').objectStore('keyval').get(k);
    q.onsuccess = () => res(q.result);
    q.onerror = () => rej(q.error);
  });
}
async function idbSet(k, v) {
  const db = await idb();
  return new Promise((res, rej) => {
    const tx = db.transaction('keyval', 'readwrite');
    tx.objectStore('keyval').put(v, k);
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
  });
}

// Downloads one language file, trying every mirror; checks that it really is a gzip model (a proxy or captive portal
// often answers 200 with an HTML page).
async function downloadLang(code) {
  const urls = LOCAL_LANGS[code] ? [chrome.runtime.getURL(LOCAL_LANGS[code])] : MIRRORS.map((m) => m(code));
  const errs = [];
  for (const url of urls) {
    const host = new URL(url).hostname;
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const u = new Uint8Array(await r.arrayBuffer());
      if (u.length < 50000 || u[0] !== 0x1f || u[1] !== 0x8b) throw new Error('not a language file (a proxy or login page answered)');
      return u;
    } catch (e) {
      errs.push(`${host}: ${e && e.name === 'TimeoutError' ? 'timed out' : (e && e.message) || e}`);
    }
  }
  throw new Error(LOCAL_LANGS[code]
    ? `The bundled "${code}" OCR data could not be read (${errs[0]}). Reinstall or reload the extension.`
    : `Could not download the "${code}" OCR language data (${errs.join('; ')}). It is fetched once and then stored; check your internet connection, firewall or proxy. English works without internet.`);
}

let langPending = 0;
const langLoads = new Map(); // code -> promise, so parallel workers do not download the same file twice
function ensureLang(code) {
  let p = langLoads.get(code);
  if (!p) {
    langPending++;
    p = (async () => {
      if (memLang.has(code)) return;
      const key = `./${code}.traineddata`;
      try { if (await idbGet(key)) return; } catch (e) { /* storage unavailable: fall through, data stays in memory */ }
      const bytes = await downloadLang(code);
      try { await idbSet(key, bytes); } catch (e) { memLang.set(code, bytes); } // quota / private profile
    })();
    langLoads.set(code, p);
    p.catch(() => langLoads.delete(code)).finally(() => { langPending--; });
  }
  return p;
}
// Language argument for createWorker: the plain "a+b" string when everything is in IndexedDB, otherwise a list where
// the in-memory languages carry their bytes.
function langArg(lang) {
  const codes = lang.split('+');
  return codes.some((c) => memLang.has(c)) ? codes.map((c) => (memLang.has(c) ? { code: c, data: memLang.get(c) } : c)) : lang;
}

/* ───────────── worker pools ───────────── */
const pools = new Map(); // "por+eng" -> { cap, free:[], waiters:[], all:[promise], busy, last }

function killPool(lang) {
  const p = pools.get(lang);
  if (!p) return;
  pools.delete(lang);
  p.all.forEach((w) => w.then((x) => x.terminate()).catch(() => {}));
  p.waiters.splice(0).forEach((q) => q.rej(new Error('The OCR engine was restarted. Try again.')));
}

function getPool(lang) {
  let p = pools.get(lang);
  if (p) { p.last = Date.now(); return p; }
  const used = () => [...pools.values()].reduce((s, x) => s + x.cap, 0);
  while (pools.size && used() + POOL_SIZE > MAX_TOTAL_WORKERS) {
    const idle = [...pools.entries()].filter(([, x]) => !x.busy).sort((a, b) => a[1].last - b[1].last)[0];
    if (!idle) break; // everything else is mid-job: share what is left instead of killing it
    killPool(idle[0]);
  }
  const want = LOW_MEM && HEAVY_LANG.test(lang) ? Math.max(1, POOL_SIZE - 1) : POOL_SIZE;
  p = { cap: Math.max(1, Math.min(want, MAX_TOTAL_WORKERS - used())), free: [], waiters: [], all: [], busy: 0, last: Date.now() };
  pools.set(lang, p);
  return p;
}

function spawn(lang) {
  return (async () => {
    if (typeof WebAssembly !== 'object') throw new Error('This browser has WebAssembly turned off (a policy or "jitless" mode), so the OCR engine cannot run.');
    for (const c of lang.split('+')) await ensureLang(c);
    try {
      // corePath is a folder: the worker itself checks for SIMD and loads tesseract-core-simd-lstm or tesseract-core-lstm
      return await Tesseract.createWorker(langArg(lang), 1, {
        workerPath: chrome.runtime.getURL('lib/worker.min.js'),
        corePath: chrome.runtime.getURL('lib/core'),
        workerBlobURL: false,
        cacheMethod: 'readOnly',
        logger: () => {}
      });
    } catch (e) {
      throw new Error('The OCR engine could not start: ' + String((e && e.message) || e).slice(0, 200));
    }
  })();
}

// Starts one more worker in the pool; on failure it removes itself and, if nothing is left, fails the queue.
function spawnInto(p, lang) {
  const wp = spawn(lang);
  p.all.push(wp);
  wp.then((w) => { w.__wp = wp; }, () => {}); // lets retire() find this worker's slot
  wp.catch((e) => {
    const i = p.all.indexOf(wp);
    if (i >= 0) p.all.splice(i, 1);
    if (!p.all.length) {
      if (pools.get(lang) === p) pools.delete(lang); // nothing works: let the next request start clean
      p.waiters.splice(0).forEach((q) => q.rej(e)); // tiles queued behind us must not hang forever
    }
  });
  return wp;
}

async function acquire(lang) {
  const p = getPool(lang);
  if (p.free.length) return { p, w: p.free.pop() };
  if (p.all.length < p.cap) return { p, w: await spawnInto(p, lang) };
  return new Promise((res, rej) => p.waiters.push({ res: (w) => res({ p, w }), rej }));
}

function release(p, w) {
  p.last = Date.now();
  const next = p.waiters.shift();
  if (next) next.res(w); else p.free.push(w);
}

// A worker that died (out of memory, wasm abort) is dropped and replaced instead of being handed out again.
function retire(p, w, lang) {
  const i = p.all.indexOf(w.__wp);
  if (i >= 0) p.all.splice(i, 1);
  Promise.resolve().then(() => w.terminate()).catch(() => {});
  if (pools.get(lang) === p && p.waiters.length && p.all.length < p.cap) spawnInto(p, lang).then((nw) => release(p, nw), () => {});
}
const DEAD_WORKER = /out of memory|memory access|unreachable|abort|RuntimeError|worker.*(terminated|crash)|allocation failed/i;

async function withWorker(lang, fn) {
  const { p, w } = await acquire(lang);
  p.busy++;
  let dead = false;
  try { return await fn(w); } catch (e) { dead = DEAD_WORKER.test(String((e && e.message) || e)); throw e; } finally {
    p.busy--;
    if (dead) retire(p, w, lang); else release(p, w);
  }
}

// Creates the whole pool in the background so the first real image does not pay for language data + wasm start-up.
async function prewarm(lang) {
  for (const c of lang.split('+')) await ensureLang(c);
  const p = getPool(lang);
  while (p.all.length < p.cap) spawnInto(p, lang).then((w) => release(p, w), () => {});
}

async function setMode(w, psm) {
  if (w.__psm === psm) return;
  await w.setParameters({ tessedit_pageseg_mode: psm, preserve_interword_spaces: '1' });
  w.__psm = psm;
}

/* ───────────── small numeric helpers ───────────── */
function median(a) {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function pct(a, q) {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))))];
}

// Evens out uneven paper: a book gutter's shadow, vignetting, a shaded patch. Tesseract binarises each tile with ONE threshold,
// so text in the dark part simply vanishes (whole lines come back missing). Returns a grey canvas with a flat white
// background, or null when the background is already even (most images) so nothing is copied.
function flattenBg(bmp) {
  const W = bmp.width, H = bmp.height, CELL = 12;
  const gw = Math.max(2, Math.ceil(W / CELL)), gh = Math.max(2, Math.ceil(H / CELL));
  const sm = new OffscreenCanvas(gw, gh), sx = sm.getContext('2d', { willReadFrequently: true });
  sx.imageSmoothingQuality = 'medium';
  sx.drawImage(bmp, 0, 0, gw, gh);
  const d = sx.getImageData(0, 0, gw, gh).data, g = new Float32Array(gw * gh);
  for (let i = 0; i < g.length; i++) g[i] = (d[i * 4] * 77 + d[i * 4 + 1] * 150 + d[i * 4 + 2] * 29) / 256;
  // paper level = local maximum (ink only ever darkens), then smoothed
  const R = Math.max(2, Math.round(40 / CELL));
  const tmp = new Float32Array(gw * gh), mx = new Float32Array(gw * gh);
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) { let m = 0; for (let k = Math.max(0, x - R); k <= Math.min(gw - 1, x + R); k++) m = Math.max(m, g[y * gw + k]); tmp[y * gw + x] = m; }
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) { let m = 0; for (let k = Math.max(0, y - R); k <= Math.min(gh - 1, y + R); k++) m = Math.max(m, tmp[k * gw + x]); mx[y * gw + x] = m; }
  let lo = 255, hi = 0;
  const srt = Array.from(mx).sort((a, b) => a - b);
  lo = srt[Math.floor(srt.length * 0.03)]; hi = srt[Math.floor(srt.length * 0.97)];
  if (hi <= 0 || (hi - lo) / hi < 0.1) return null;
  const bgc = new OffscreenCanvas(gw, gh), bx = bgc.getContext('2d');
  const id = bx.createImageData(gw, gh);
  for (let i = 0; i < mx.length; i++) { const v = Math.max(1, Math.min(255, mx[i])); id.data[i * 4] = id.data[i * 4 + 1] = id.data[i * 4 + 2] = v; id.data[i * 4 + 3] = 255; }
  bx.putImageData(id, 0, 0);
  const full = new OffscreenCanvas(W, H), fx = full.getContext('2d', { willReadFrequently: true });
  fx.imageSmoothingEnabled = true; fx.imageSmoothingQuality = 'high';
  fx.drawImage(bgc, 0, 0, W, H);
  const bgd = fx.getImageData(0, 0, W, H);
  fx.drawImage(bmp, 0, 0);
  const img = fx.getImageData(0, 0, W, H), a = img.data, b = bgd.data;
  const white = hi;
  for (let i = 0; i < a.length; i += 4) {
    const gry = (a[i] * 77 + a[i + 1] * 150 + a[i + 2] * 29) >> 8;
    let v = (gry * white) / b[i]; if (v > 255) v = 255;
    a[i] = a[i + 1] = a[i + 2] = v;
  }
  fx.putImageData(img, 0, 0);
  return full;
}

/* ───────────── 1. analysing the picture (columns, text rows, line pitch) ───────────── */
// A small copy is enough. "Ink" = strong local edges, which (unlike a plain threshold) survives yellowed paper,
// scanner shading and the dark gradient near a book's gutter.
function analyze(bmp) {
  const W = bmp.width, H = bmp.height;
  const s = Math.min(1, 1500 / Math.max(W, H));
  const pw = Math.max(4, Math.round(W * s)), ph = Math.max(4, Math.round(H * s));
  const cv = new OffscreenCanvas(pw, ph);
  const cx = cv.getContext('2d', { willReadFrequently: true });
  cx.imageSmoothingQuality = 'medium';
  cx.drawImage(bmp, 0, 0, pw, ph);
  const d = cx.getImageData(0, 0, pw, ph).data;
  const g0 = new Uint8Array(pw * ph);
  for (let i = 0; i < g0.length; i++) g0[i] = (d[i * 4] * 77 + d[i * 4 + 1] * 150 + d[i * 4 + 2] * 29) >> 8;
  // 3x3 box blur first: grain / JPEG noise would otherwise count as "ink" everywhere and glue all text rows together
  const g = new Uint8Array(pw * ph), tmp = new Uint16Array(pw * ph), hist = new Uint32Array(256);
  for (let y = 0; y < ph; y++) { const o = y * pw; for (let x = 0; x < pw; x++) tmp[o + x] = g0[o + Math.max(0, x - 1)] + g0[o + x] + g0[o + Math.min(pw - 1, x + 1)]; }
  for (let y = 0; y < ph; y++) {
    const o = y * pw, o1 = Math.max(0, y - 1) * pw, o2 = Math.min(ph - 1, y + 1) * pw;
    for (let x = 0; x < pw; x++) { const v = ((tmp[o1 + x] + tmp[o + x] + tmp[o2 + x]) / 9) | 0; g[o + x] = v; hist[v]++; }
  }
  const at = (q) => { let acc = 0; const t = g.length * q; for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= t) return v; } return 255; };
  const bg = at(0.5), contrast = Math.max(40, at(0.99) - at(0.01));
  const gm = new Uint8Array(pw * ph), gh = new Uint32Array(512);
  for (let y = 1; y < ph - 1; y++) {
    for (let x = 1; x < pw - 1; x++) { const i = y * pw + x, m = Math.abs(g[i + 1] - g[i - 1]) + Math.abs(g[i + pw] - g[i - pw]); gm[i] = m > 255 ? 255 : m; gh[m]++; }
  }
  let acc = 0, noise = 0;
  for (let v = 0; v < 512; v++) { acc += gh[v]; if (acc >= pw * ph * 0.5) { noise = v; break; } } // median gradient = noise level on blank paper
  const thr = Math.max(12, contrast * 0.25, 4 * noise);
  const ink = new Uint8Array(pw * ph);
  let total = 0;
  for (let i = 0; i < gm.length; i++) if (gm[i] > thr) { ink[i] = 1; total++; }
  return { W, H, s, pw, ph, ink, bg, blank: pw * ph > 2000 && total < pw * ph * 0.0003 };
}

// Two pages / two columns: split at a blank vertical band near the middle. Returns [[a,b),...] in small px.
function findColumns(an) {
  const { W, pw, ph, ink } = an;
  if (!(pw > ph * 0.8 && W > 900)) return [[0, pw]];
  const col = new Float32Array(pw);
  for (let y = 0; y < ph; y++) { const o = y * pw; for (let x = 0; x < pw; x++) col[x] += ink[o + x]; }
  for (let x = 0; x < pw; x++) col[x] /= ph;
  const lo = Math.floor(pw * 0.38), hi = Math.ceil(pw * 0.62), need = Math.max(3, Math.round(pw * 0.012));
  let best = null, run = -1;
  for (let x = lo; x <= hi; x++) {
    if (col[x] <= 0.006) { if (run < 0) run = x; }
    if ((col[x] > 0.006 || x === hi) && run >= 0) {
      const end = col[x] > 0.006 ? x : x + 1;
      if (end - run >= need && (!best || end - run > best[1] - best[0])) best = [run, end];
      run = -1;
    }
  }
  if (best) {
    let l = 0, r = 0;
    for (let x = 0; x < best[0]; x++) l += col[x];
    for (let x = best[1]; x < pw; x++) r += col[x];
    if (l >= 0.01 * best[0] && r >= 0.01 * (pw - best[1])) { const m = Math.round((best[0] + best[1]) / 2); return [[0, m], [m, pw]]; }
  }
  return [[0, pw]];
}

function rowProfile(an, a, b) {
  const { pw, ph, ink } = an, rp = new Float32Array(ph), w = Math.max(1, b - a);
  for (let y = 0; y < ph; y++) { let c = 0; const o = y * pw; for (let x = a; x < b; x++) c += ink[o + x]; rp[y] = c / w; }
  return rp;
}

// Runs of rows that contain text: [[y0,y1),...]
function rowRuns(rp) {
  const nz = [];
  for (let i = 0; i < rp.length; i++) if (rp[i] > 0.003) nz.push(rp[i]);
  if (nz.length < 3) return [];
  const thr = Math.max(0.004, pct(nz, 0.8) * 0.04); // low: a short line ("—Sí.") carries only a few percent of the ink of a full one
  const runs = [];
  let a = -1, last = -1, gap = 0;
  for (let y = 0; y < rp.length; y++) {
    if (rp[y] > thr) { if (a < 0) a = y; last = y; gap = 0; }
    else if (a >= 0 && ++gap > 1) { runs.push([a, last + 1]); a = -1; }
  }
  if (a >= 0) runs.push([a, last + 1]);
  const mh = median(runs.map((r) => r[1] - r[0]));
  return runs.filter((r) => r[1] - r[0] >= Math.max(2, 0.3 * mh)); // hairlines (scan border, rules) are not text rows
}

// Line spacing from the autocorrelation of the row profile; robust when tight leading merges neighbouring lines.
function acPitch(rp, y0, y1, lo, hi) {
  const n = y1 - y0;
  hi = Math.min(hi, Math.floor(n / 3));
  if (n < 24 || hi <= lo + 2) return 0;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += rp[y0 + i];
  mean /= n;
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = rp[y0 + i] - mean;
  const ac = new Float32Array(hi + 2);
  for (let l = 0; l <= hi + 1; l++) { let s = 0; for (let i = 0; i + l < n; i++) s += x[i] * x[i + l]; ac[l] = s / (n - l); }
  if (ac[0] <= 1e-12) return 0;
  for (let l = 0; l <= hi + 1; l++) ac[l] /= ac[0];
  let best = 0;
  const peaks = [];
  for (let l = lo; l <= hi; l++) if (ac[l] > ac[l - 1] && ac[l] >= ac[l + 1] && ac[l] > 0.12) { peaks.push(l); if (ac[l] > best) best = ac[l]; }
  const l = peaks.find((p) => ac[p] >= 0.75 * best);
  if (!l) return 0;
  const den = ac[l - 1] - 2 * ac[l] + ac[l + 1];
  return l + (den < 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (ac[l - 1] - ac[l + 1]) / den)) : 0);
}

// -> { pitch, h, n } in small px (pitch = baseline-to-baseline, h = height of a text row), or null
function estimatePitch(rp, runs) {
  if (!runs.length) return null;
  const medH = median(runs.map((r) => r[1] - r[0]));
  const diffs = [];
  for (let i = 0; i + 1 < runs.length; i++) {
    const d = runs[i + 1][0] - runs[i][0];
    if (d >= 0.6 * medH && d <= 1.9 * medH) diffs.push(d);
  }
  const pr = diffs.length >= 2 ? median(diffs) : 0;
  const pa = runs.length >= 6 ? acPitch(rp, runs[0][0], runs[runs.length - 1][1], Math.max(3, Math.round(medH * 0.9)), Math.round(medH * 4)) : 0;
  let pitch;
  if (pr && pa) { const r = pr / pa; pitch = r > 1.35 ? pa : r < 0.65 ? pr : (runs.length >= 6 ? pa : pr); }
  else pitch = pr || pa || medH * 1.3;
  return { pitch, h: medH, n: runs.length };
}

function chooseScale(pitchNative, W, H) {
  if (!(pitchNative > 0)) return 1;
  // down to MIN_SCALE as well: big type (hi-dpi screenshots) costs time for nothing, the net rescales every line to ~36 px anyway
  const f = Math.max(MIN_SCALE, Math.min(3, (pitchNative > 32 ? SHRINK_PITCH : TARGET_PITCH) / pitchNative, Math.sqrt(PIXEL_BUDGET / (W * H))));
  return Math.abs(f - 1) < 0.08 ? 1 : Math.round(f * 100) / 100;
}

/* ───────────── 2. cutting an image into tiles that can be read in parallel ───────────── */
// N = workers available. Returns { tiles:[{x,y,w,h,col,psm,f,band?}], f, pitch }.
function planTiles(an, N) {
  const { W, H, s, pw, ph } = an;
  const cols = findColumns(an);
  const infos = cols.map(([a, b]) => { const rp = rowProfile(an, a, b); const runs = rowRuns(rp); return { a, b, runs, est: estimatePitch(rp, runs) }; });
  const ests = infos.map((i) => i.est).filter(Boolean);
  const pitchS = ests.length ? median(ests.map((e) => e.pitch)) : 0;
  const medHS = ests.length ? median(ests.map((e) => e.h)) : 0;
  const pitch = pitchS / s;
  const f = chooseScale(pitch, W, H);
  const cover = { s, medH: medHS / s, pitch, cols: infos.map((ci, k) => ({ k, X0: ci.a === 0 ? 0 : Math.round(ci.a / s), X1: ci.b >= pw ? W : Math.round(ci.b / s), runs: ci.runs })) };
  const whole = { tiles: [{ x: 0, y: 0, w: W, h: H, col: 0, psm: '3', f }], f, pitch, cover, single: true };
  if (W * H < 120000 || !pitchS) return whole;

  const px = (v) => Math.round(v / s);
  const body = [], bands = [], plans = [];
  infos.forEach((ci, k) => {
    const X0 = ci.a === 0 ? 0 : px(ci.a), X1 = ci.b >= pw ? W : px(ci.b);
    const R = ci.runs;
    if (!R.length) return; // blank page / margin: nothing to read
    let top = 0, bot = ph, i0 = 0, i1 = R.length;
    // a lone line at the very top / bottom, set apart from the text by a clear gap, is a running header / page number:
    // it gets its own tile, read as a single line at the scale its own (smaller) type needs.
    if (R.length >= 4 && medHS) {
      const r0 = R[0], r1 = R[1];
      if (r0[1] - r0[0] <= 1.7 * medHS && r1[0] - r0[1] >= medHS && r0[1] < 0.2 * ph) {
        top = Math.round((r0[1] + r1[0]) / 2); i0 = 1;
        bands.push({ kind: 'header', y0: Math.max(0, r0[0] - 4), y1: top, hh: r0[1] - r0[0], k, X0, X1 });
      }
      const rl = R[R.length - 1], rq = R[R.length - 2];
      if (R.length - i0 >= 3 && rl[1] - rl[0] <= 1.7 * medHS && rl[0] - rq[1] >= medHS && rl[0] > 0.8 * ph) {
        bot = Math.round((rq[1] + rl[0]) / 2); i1 = R.length - 1;
        bands.push({ kind: 'footer', y0: bot, y1: Math.min(ph, rl[1] + 4), hh: rl[1] - rl[0], k, X0, X1 });
      }
    }
    plans.push({ k, X0, X1, top, bot, runs: R.slice(i0, i1) });
  });
  // Recognition time is ~linear in the number of lines and one worker handles one tile at a time, so the body is cut into
  // equal-LINE tiles: a multiple of the worker count (every worker gets the same amount), more and smaller ones when there is
  // plenty of text so the last tile does not leave the others idle. Cuts only fall in the blank gaps between text rows.
  const lines = plans.reduce((a, p) => a + p.runs.length, 0);
  const T = Math.max(plans.length, Math.min(N * (lines >= 10 * N ? 2 : 1), Math.floor(lines / MIN_TILE_LINES)));
  const share = plans.map((p) => Math.max(1, Math.round((T * p.runs.length) / Math.max(1, lines))));
  const capOf = (p) => Math.max(1, Math.floor(p.runs.length / MIN_TILE_LINES));
  share.forEach((v, i) => { share[i] = Math.min(v, capOf(plans[i])); });
  for (let guard = 0; guard < 20 && share.reduce((a, b) => a + b, 0) > T; guard++) { let j = 0; share.forEach((v, i) => { if (v / plans[i].runs.length > share[j] / plans[j].runs.length) j = i; }); if (share[j] > 1) share[j]--; else break; }
  plans.forEach((pl, pi) => {
    const R = pl.runs, n = R.length, kc = share[pi];
    const cuts = [pl.top];
    if (kc > 1 && n > 1) {
      let prevIdx = 0;
      for (let q = 1; q < kc; q++) {
        const ideal = Math.round((n * q) / kc), win = Math.max(1, Math.round((0.2 * n) / kc));
        let pick = null, bs = -Infinity;
        for (let j = Math.max(prevIdx + 3, ideal - win); j <= Math.min(n - 3, ideal + win); j++) { // cut falls between run j-1 and run j
          const len = R[j][0] - R[j - 1][1], sc = Math.min(len, 3 * pitchS) / pitchS - 0.6 * Math.abs(j - ideal);
          if (sc > bs) { bs = sc; pick = j; }
        }
        if (pick == null) continue;
        cuts.push(Math.round((R[pick - 1][1] + R[pick][0]) / 2));
        prevIdx = pick;
      }
    }
    cuts.push(pl.bot);
    for (let i = 0; i + 1 < cuts.length; i++) {
      const Y0 = cuts[i] <= 0 ? 0 : px(cuts[i]), Y1 = cuts[i + 1] >= ph ? H : px(cuts[i + 1]);
      if (pl.X1 - pl.X0 > 20 && Y1 - Y0 > 12) body.push({ x: pl.X0, y: Y0, w: pl.X1 - pl.X0, h: Y1 - Y0, col: pl.k, psm: '3', f, cost: R.length / cuts.length });
    }
  });
  for (const b of bands) {
    const Y0 = px(b.y0), Y1 = b.y1 >= ph ? H : px(b.y1);
    const hn = Math.max(1, b.hh / s);
    if (b.X1 - b.X0 > 20 && Y1 - Y0 > 8) body.push({ x: b.X0, y: Y0, w: b.X1 - b.X0, h: Y1 - Y0, col: b.k, psm: '7', f: Math.round(Math.min(3, Math.max(1, 30 / hn)) * 100) / 100, band: b.kind, _band: true });
  }
  const big = body.filter((t) => !t._band).sort((a, b) => (b.cost || 0) - (a.cost || 0) || b.w * b.h - a.w * a.h);
  const small = body.filter((t) => t._band);
  const tiles = big.concat(small);
  return tiles.length ? { tiles, f, pitch, cover } : whole;
}

// Tesseract's page layout step sometimes drops a whole block (a big heading plus the lines next to it, text on a shaded
// patch) without any trace. The analysis saw ink rows there, so rows that no recognised line covers are read again as their
// own small tiles (single block / single line mode, which skip the layout guesswork).
function findMissing(plan, raw) {
  const out = [], c0 = plan.cover;
  if (!c0 || !(c0.medH > 0)) return out;
  const s = c0.s, mh = c0.medH, P = c0.pitch || mh * 1.3;
  for (const c of c0.cols) {
    const ls = plan.single ? raw : raw.filter((l) => (l.col || 0) === c.k);
    const miss = [];
    c.runs.forEach(([a, b], ri) => {
      const y0 = a / s, y1 = b / s, h = y1 - y0;
      if (h < 0.5 * mh || h > 2.2 * mh) return; // not line-shaped (picture, rule, big display type that was read)
      if (!ls.some((l) => Math.min(l.y1, y1) - Math.max(l.y0, y0) >= 0.3 * h)) miss.push([y0, y1, ri]);
    });
    for (let i = 0; i < miss.length;) {
      const j = i; // one tile per row: single-line mode is the most reliable (a row that merged two tight lines is read as a block)
      // cut in the blank gap to the neighbouring (already read) rows so no half line sneaks into the tile
      const pr = c.runs[miss[i][2] - 1], nx = c.runs[miss[j][2] + 1];
      const y0 = Math.max(0, Math.floor(pr ? (pr[1] / s + miss[i][0]) / 2 : miss[i][0] - 0.35 * P));
      const y1 = Math.ceil(nx ? (miss[j][1] + nx[0] / s) / 2 : miss[j][1] + 0.35 * P);
      out.push({ x: c.X0, y: y0, w: c.X1 - c.X0, h: y1 - y0, col: c.k, psm: miss[i][1] - miss[i][0] > 1.45 * mh ? '6' : '7', f: plan.f, recovered: true });
      i = j + 1;
    }
  }
  return out.slice(0, 10);
}

async function renderTile(bmp, t, bg) {
  const rw = Math.max(1, Math.round(t.w * t.f)), rh = Math.max(1, Math.round(t.h * t.f));
  const c = new OffscreenCanvas(rw + 2 * PAD, rh + 2 * PAD);
  const cx = c.getContext('2d');
  cx.fillStyle = `rgb(${bg},${bg},${bg})`;
  cx.fillRect(0, 0, c.width, c.height);
  cx.imageSmoothingEnabled = true;
  cx.imageSmoothingQuality = 'high';
  cx.drawImage(bmp, t.x, t.y, t.w, t.h, PAD, PAD, rw, rh);
  return { img: await c.convertToBlob({ type: 'image/png' }), rw, rh };
}

/* ───────────── 3. reading tiles, turning Tesseract output into line records ───────────── */
// Chinese/Japanese models emit "日 本 語" with spaces between characters (we keep interword spaces on);
// those spaces are not real, and they would also fail the "mostly letters" test.
const HAN_GAP = /([぀-ヿ㐀-鿿])\s+(?=[぀-ヿ㐀-鿿])/g;

// -> line records in INPUT image px: { text, conf, x0,y0,x1,y1, base, pid, col, band }
function extractLines(data, t, ti, geo) {
  const out = [];
  const kx = t.w / geo.rw, ky = t.h / geo.rh, pad = geo.pad;
  const mx = (v) => t.x + (v - pad) * kx, my = (v) => t.y + (v - pad) * ky;
  let pn = 0;
  for (const b of data.blocks || []) {
    for (const p of b.paragraphs || []) {
      pn++;
      for (const l of p.lines || []) {
        const text = (l.text || '').replace(/\s+/g, ' ').trim().replace(HAN_GAP, '$1').replace(/^[|\\/_~]+\s*/, '').replace(/\s*[|\\/_~]+$/, '');
        if (!text || !l.bbox) continue;
        let bb = l.bbox;
        if (t.psm === '7' && l.words && l.words.length) { // single-line mode reports the whole tile as the line box: use the words
          bb = { x0: Math.min(...l.words.map((w) => w.bbox.x0)), y0: Math.min(...l.words.map((w) => w.bbox.y0)), x1: Math.max(...l.words.map((w) => w.bbox.x1)), y1: Math.max(...l.words.map((w) => w.bbox.y1)) };
        }
        const r = { text, conf: l.confidence || 0, x0: mx(bb.x0), y0: my(bb.y0), x1: mx(bb.x1), y1: my(bb.y1), base: null, pid: ti + '.' + pn, col: t.col || 0, band: t.band || null };
        const bl = l.baseline;
        if (bl && bl.has_baseline) {
          const by = my((bl.y0 + bl.y1) / 2), h = r.y1 - r.y0;
          if (by >= r.y0 && by <= r.y1 + 0.3 * h) r.base = by;
        }
        out.push(r);
      }
    }
  }
  return out;
}

async function readTiles(lang, bmp, blob, an, tiles) {
  // Tiles are rendered in parallel but handed to workers strictly in plan order (biggest first, one-line header/footer tiles
  // last): with first-come-first-served the quick-to-render small tiles grabbed workers first and a big tile started late.
  let prevStarted = Promise.resolve();
  const parts = await Promise.all(tiles.map(async (t, ti) => {
    const myTurn = prevStarted;
    let started;
    prevStarted = new Promise((r) => { started = r; });
    try {
      const whole = !!blob && t.w === bmp.width && t.h === bmp.height && t.f === 1;
      let img, geo;
      const tr0 = performance.now();
      if (whole) { img = blob; geo = { rw: t.w, rh: t.h, pad: 0 }; }
      else { const r = await renderTile(bmp, t, an.bg); img = r.img; geo = { rw: r.rw, rh: r.rh, pad: PAD }; }
      const tr1 = performance.now();
      await myTurn;
      return await withWorker(lang, async (w) => {
        started();
        const tw = performance.now();
        await setMode(w, t.psm || '3');
        const { data } = await w.recognize(img, {}, { text: true, blocks: true, hocr: false, tsv: false });
        if (globalThis.__STT_PROF) globalThis.__STT_PROF.tiles.push({ ti, w: t.w, h: t.h, f: t.f, psm: t.psm, render: tr1 - tr0, wait: tw - tr1, rec: performance.now() - tw });
        return extractLines(data, t, ti, geo);
      });
    } finally { started(); }
  }));
  return parts.flat();
}

/* ───────────── 4. paragraph reconstruction (pure functions, no DOM) ───────────── */
function joinTexts(parts) {
  let s = '';
  for (const t of parts) {
    if (!t) continue;
    if (!s) s = t;
    else if (CJK.test(t[0]) || CJK.test(s[s.length - 1])) s += t;
    else if (/\p{L}-$/u.test(s) && /^\p{Ll}/u.test(t)) s = s.slice(0, -1) + t; // "determi-" + "nados" -> "determinados"
    else s += ' ' + t;
  }
  return s;
}

const TERMINAL = /[.!?:;…»”"’。！？」』]\s*$/u;
const endsTerminal = (s) => TERMINAL.test(s);
const DASH_TURN = /^[—–‒―-]\s*(?:[\p{Lu}\p{N}¿¡«"“„'‘…(\[]|$)/u; // "—¿Vienes?" / "– Sí." : a new speaker takes the floor
const DASH_ATTR = /^[—–‒―-]\s*\p{Ll}/u; // "—preguntó ella." : the narrator's tag, still the same turn
const BULLET = /^(?:[•·▪●○◦■□►▶*]|\d{1,2}[.)]|[a-zA-Z][.)])\s+\S/u; // list markers
const QUOTE_OPEN = /^[«"“„]\s*\S/u;
const isTurn = (s) => DASH_TURN.test(s) || QUOTE_OPEN.test(s);
const startsLow = (s) => /^[\p{Ll},;:)\]]/u.test(s) || DASH_ATTR.test(s) || (!!s && CJK.test(s[0]));

// 'ok' = real text, 'ghost' = wide but garbled (kept only as a placeholder so one bad line does not split a
// paragraph), 'tiny' = 1-2 letters (decided later by neighbours), 'drop' = noise.
function classify(l) {
  const c = l.text.replace(/\s/g, '');
  if (!c) return 'drop';
  const letters = (c.match(/\p{L}/gu) || []).length, alnum = (c.match(/[\p{L}\p{N}]/gu) || []).length;
  if (/^[—–\-·.|]*\p{N}{1,4}[—–\-·.|]*$/u.test(c)) { l.num = true; return l.conf >= 60 ? 'ok' : 'drop'; } // page numbers
  const wide = l.x1 - l.x0 >= 4 * Math.max(1, l.h);
  if (!letters) return wide && c.length >= 4 ? 'ghost' : 'drop'; // rules, ornaments, specks
  // a dialogue turn is mostly punctuation when it is short: "—Sí." / "«Ah»." / "—¿Y?" are real text
  if (isTurn(l.text) && l.conf >= 35) return 'ok';
  const core = c.replace(/^[—–\-«»"“”¿¡'‘’.…,;:()\[\]]+|[—–\-«»"“”?!.…,;:'‘’()\[\]]+$/gu, '');
  if (core.length <= 2) return l.conf >= 80 ? 'tiny' : 'drop';
  if (alnum / c.length < 0.55) return wide ? 'ghost' : 'drop';
  if (l.conf < 25) return wide ? 'ghost' : 'drop';
  // 25-40: Tesseract is unsure (photos, stylised type, blur) - keep it when it still looks like words
  if (l.conf < 40 && !(alnum / c.length >= 0.8 && /\p{L}{3}/u.test(c))) return wide ? 'ghost' : 'drop';
  return 'ok';
}

// Within one tile-column, split further if the lines themselves show a blank vertical band (spread read as one tile).
function splitCols(lines, W, h) {
  const body = lines.filter((l) => !l.band && l.cls !== 'drop');
  const n = body.length;
  if (n < 12) return [lines];
  const BIN = Math.max(2, Math.round(W / 400)), nb = Math.ceil(W / BIN) + 1;
  const cov = new Int32Array(nb);
  for (const l of body) for (let b = Math.max(0, Math.floor(l.x0 / BIN)); b <= Math.min(nb - 1, Math.floor(l.x1 / BIN)); b++) cov[b]++;
  const tol = Math.floor(n * 0.06);
  let first = 0, last = nb - 1;
  while (first < nb && cov[first] <= tol) first++;
  while (last >= 0 && cov[last] <= tol) last--;
  if (last - first < 4) return [lines];
  const minGap = Math.max(3, Math.round((1.5 * h) / BIN));
  let cuts = [], run = -1;
  for (let b = first; b <= last + 1; b++) {
    const empty = b <= last && cov[b] <= tol;
    if (empty && run < 0) run = b;
    if (!empty && run >= 0) { if (b - run >= minGap) cuts.push(((run + b) / 2) * BIN); run = -1; }
  }
  const idx = (l) => { const cx = (l.x0 + l.x1) / 2; let i = 0; while (i < cuts.length && cx > cuts[i]) i++; return i; };
  for (;;) {
    if (!cuts.length) return [lines];
    const cnt = new Array(cuts.length + 1).fill(0);
    for (const l of body) cnt[idx(l)]++;
    let sm = 0;
    for (let i = 1; i < cnt.length; i++) if (cnt[i] < cnt[sm]) sm = i;
    if (cnt[sm] >= 4) break;
    // fold the smallest cluster into its smaller neighbour
    const drop = sm === 0 ? 0 : sm === cnt.length - 1 ? sm - 1 : (cnt[sm - 1] <= cnt[sm + 1] ? sm - 1 : sm);
    cuts = cuts.filter((_, i) => i !== drop);
  }
  const out = Array.from({ length: cuts.length + 1 }, () => []);
  for (const l of lines) out[idx(l)].push(l);
  return out.filter((c) => c.length);
}

function assignColumns(lines, W, h) {
  const byTile = new Map();
  for (const l of lines) { const k = l.col || 0; if (!byTile.has(k)) byTile.set(k, []); byTile.get(k).push(l); }
  const out = [];
  for (const k of [...byTile.keys()].sort((a, b) => a - b)) {
    for (const c of splitCols(byTile.get(k), W, h)) out.push(c.sort((a, b) => a.cy - b.cy || a.x0 - b.x0));
  }
  return out;
}

// Does line B start a new paragraph after line A (A = previous real text line, d = vertical step to B)?
function shouldBreak(A, B, d, st, P) {
  if (A.band !== B.band) return true; // header/footer tiles stand alone
  if (d > 1.5 * Math.max(P, 1.1 * Math.max(A.h, B.h))) return true; // a clear vertical gap (big type has big leading too)
  if (B.x0 >= A.x1 || A.x0 >= B.x1) return true; // side by side, not one flow
  if (A.text.length >= 8 && B.text.length >= 8 && Math.max(A.h, B.h) / Math.max(1, Math.min(A.h, B.h)) > 1.4) return true; // type size changes
  if (Math.min(A.text.length, B.text.length) >= 4) { // a short line of much bigger/smaller type ("PUEBLO" over a subtitle)
    const ca = (A.x1 - A.x0) / A.text.length, cb = (B.x1 - B.x0) / B.text.length;
    if (Math.max(ca, cb) / Math.max(1, Math.min(ca, cb)) > 1.9) return true;
  }
  if (DASH_TURN.test(B.text)) return true; // dialogue: every dash turn is its own paragraph, whatever the line above looks like
  const endsT = endsTerminal(A.text), low = startsLow(B.text);
  const cw = Math.max(1, (A.x1 - A.x0) / Math.max(1, A.text.length)), shortA = A.x1 < st.R - 2.5 * P;
  // greedy line wrapping: if the next word would still have fitted at the end of A, A was ended on purpose (list item,
  // poem, address, a short dialogue line ...) - even when the next line starts in lower case
  const w1 = B.text.split(' ')[0].length * Math.max(1, (B.x1 - B.x0) / Math.max(1, B.text.length));
  // centered blocks (posters, signs, headings): compare line WIDTHS with the widest line instead of right edges
  const centered = Math.abs((A.x0 + A.x1) / 2 - (B.x0 + B.x1) / 2) < 1.5 * cw && Math.abs(A.x0 - B.x0) > 0.7 * cw;
  const ragged = !centered && !/[-‐]$/.test(A.text) && st.R - A.x1 > 1.4 * w1 + cw && A.x1 < st.R - 1.2 * P;
  if (ragged) return true;
  if (BULLET.test(B.text) && !centered) return true; // list items
  if (Math.abs(A.x0 - B.x0) < 2 * cw) { // "- item" lists: the same marker at the same indent on both lines
    if (/^[-–]\s+\S/.test(A.text) && /^[-–]\s+\S/.test(B.text)) return true;
    if (/^[—―‒]/.test(A.text) && /^[—―‒]/.test(B.text) && (endsT || A.x1 < st.R - 1.2 * P)) return true;
  }
  if (QUOTE_OPEN.test(B.text) && endsT) return true;
  if (!endsT && low) return false; // the sentence obviously goes on (also across tile cuts / Tesseract paragraph splits)
  const indented = !centered && B.x0 - A.x0 > 0.7 * P;
  if (endsT && (indented || shortA)) return true;
  if (!endsT && !low && indented) return true;
  return false;
}

function groupColumn(col, st, P) {
  const groups = [];
  let cur = null, A = null, prev = null, ghosts = 0;
  const close = () => {
    if (cur) {
      while (cur.lines.length && cur.lines[cur.lines.length - 1].cls === 'ghost') cur.lines.pop();
      if (cur.lines.length) groups.push(cur);
    }
    cur = null; A = null; ghosts = 0;
  };
  for (const B of col) {
    if (B.cls === 'ghost') {
      if (cur && B.cy - prev.cy <= 1.5 * P && ghosts < 2 && B.band === prev.band) { cur.lines.push(B); ghosts++; } else close();
      prev = B;
      continue;
    }
    if (cur && shouldBreak(A, B, B.cy - prev.cy, st, P)) close();
    if (!cur) cur = { lines: [] };
    cur.lines.push(B); A = B; prev = B; ghosts = 0;
  }
  close();
  return groups;
}

function hasPageNum(t) {
  const w = t.split(/\s+/).map((x) => x.replace(/[^\p{L}\p{N}]/gu, '')).filter(Boolean);
  if (w.length === 1) return /^\d{1,4}$/.test(w[0]);
  if (w.length < 3) return false;
  return /^\d{1,4}$/.test(w[0]) || /^\d{1,4}$/.test(w[w.length - 1]);
}
function upperRatio(t) {
  const L = t.match(/\p{L}/gu) || [];
  if (L.length < 4) return 0;
  return L.filter((c) => c !== c.toLowerCase()).length / L.length;
}

function linePitches(lines) {
  if (lines.length < 2) return [];
  const useBase = lines.every((l) => l.base != null);
  const ys = lines.map((l) => (useBase ? l.base : l.cy));
  const med = median(lines.map((l) => l.h));
  const d = [];
  for (let i = 0; i + 1 < ys.length; i++) { const v = ys[i + 1] - ys[i]; if (v >= 0.5 * med && v <= 2.2 * med) d.push(v); }
  return d;
}

const bboxOf = (ls) => ({
  x0: Math.min(...ls.map((l) => l.x0)), y0: Math.min(...ls.map((l) => l.y0)),
  x1: Math.max(...ls.map((l) => l.x1)), y1: Math.max(...ls.map((l) => l.y1))
});

// A body paragraph longer than MAX_PARA characters (a run-on block, text without punctuation, a broken-up layout) is cut into
// pieces: at the last sentence end that keeps a piece under the cap, else at a line end. Translation quality and layout both
// degrade with giant paragraphs.
function splitLong(it) {
  if (it.role !== 'body') return [it];
  const flat = [];
  it.segs.forEach((sg, si) => sg.ok.forEach((l) => flat.push({ l, si })));
  if (flat.reduce((a, x) => a + x.l.text.length + 1, 0) <= MAX_PARA) return [it];
  const cuts = []; // index of the first line of each further piece
  let len = 0, good = -1, goodLen = 0;
  for (let i = 0; i < flat.length; i++) {
    const n = flat[i].l.text.length + 1;
    if (len + n > MAX_PARA && i > 0) {
      const at = good > 0 && goodLen >= 0.3 * MAX_PARA ? good + 1 : i;
      cuts.push(at);
      len = flat.slice(at, i).reduce((a, x) => a + x.l.text.length + 1, 0); good = -1;
    }
    len += n;
    if (endsTerminal(flat[i].l.text) && len >= 0.3 * MAX_PARA) { good = i; goodLen = len; }
  }
  const bounds = [0, ...cuts, flat.length], out = [];
  for (let k = 0; k + 1 < bounds.length; k++) {
    const part = flat.slice(bounds[k], bounds[k + 1]), segs = [];
    for (const x of part) { const last = segs[segs.length - 1]; if (last && last.si === x.si) last.ok.push(x.l); else segs.push({ si: x.si, ok: [x.l] }); }
    out.push({ ...it, segs: segs.map((sg) => ({ lines: sg.ok, ok: sg.ok })), first: part[0].l, last: part[part.length - 1].l });
  }
  return out;
}

// Tesseract sometimes breaks one printed line in two at a smudged or unreadable spot ("inmóvil, mil" + "ndola con unos ...").
// Two fragments on the same row with a small gap are one line again.
function mergeFragments(raw) {
  const ls = raw.slice().sort((a, b) => a.x0 - b.x0), kept = [];
  for (const B of ls) {
    const bh = Math.max(1, B.y1 - B.y0);
    const A = B.conf >= 50 ? kept.find((a) => {
      const ah = Math.max(1, a.y1 - a.y0), ov = Math.min(a.y1, B.y1) - Math.max(a.y0, B.y0);
      return (a.col || 0) === (B.col || 0) && a.band === B.band && ov >= 0.6 * Math.min(ah, bh) && B.x0 - a.x1 >= -2 && B.x0 - a.x1 <= 1.5 * Math.max(ah, bh) && a.conf >= 50;
    }) : null;
    if (!A) { kept.push(B); continue; }
    const na = A.text.length, nb = B.text.length;
    A.text += ' ' + B.text;
    A.conf = (A.conf * na + B.conf * nb) / (na + nb);
    A.x1 = Math.max(A.x1, B.x1); A.y0 = Math.min(A.y0, B.y0); A.y1 = Math.max(A.y1, B.y1);
  }
  return kept;
}

// raw = line records (see extractLines). Returns { paragraphs:[P...], pitch } as documented in the reply contract.
function buildParagraphs(raw, W, H) {
  const lines = [];
  for (const l of mergeFragments(raw)) {
    l.h = Math.max(1, l.y1 - l.y0); l.cy = (l.y0 + l.y1) / 2;
    l.cls = classify(l);
    if (l.cls !== 'drop') lines.push(l);
  }
  if (!lines.length) return { paragraphs: [], pitch: 0 };
  const okBody = lines.filter((l) => l.cls === 'ok' && !l.num && !l.band && l.text.length >= 5).map((l) => l.h);
  const bodyH = median(okBody.length ? okBody : lines.filter((l) => l.cls === 'ok').map((l) => l.h)) || median(lines.map((l) => l.h)) || 20;

  const cols = assignColumns(lines, W, bodyH);
  // tiny (1-2 letter) lines survive only when they sit right next to real text
  for (const col of cols) {
    for (let i = 0; i < col.length; i++) {
      const l = col[i];
      if (l.cls !== 'tiny') continue;
      const near = (o) => o && o.cls === 'ok' && !o.num && Math.abs(o.cy - l.cy) <= 1.8 * bodyH && o.x0 < l.x1 && o.x1 > l.x0;
      l.cls = near(col[i - 1]) || near(col[i + 1]) ? 'ok' : 'drop';
    }
  }
  for (let c = 0; c < cols.length; c++) cols[c] = cols[c].filter((l) => l.cls !== 'drop');

  // body line pitch: spacing of consecutive lines Tesseract itself put in one paragraph
  const ds = [];
  for (const col of cols) {
    for (let i = 0; i + 1 < col.length; i++) {
      const a = col[i], b = col[i + 1];
      if (a.cls !== 'ok' || b.cls !== 'ok' || a.pid !== b.pid || a.band) continue;
      const d = a.base != null && b.base != null ? b.base - a.base : b.cy - a.cy;
      if (d > 0.7 * bodyH && d < 2 * bodyH) ds.push(d);
    }
  }
  const P = ds.length >= 3 ? median(ds) : 1.25 * bodyH;

  // groups per column
  const colGroups = [];
  cols.forEach((col, ci) => {
    const use = col.filter((l) => l.cls === 'ok' && !l.band);
    const base = use.length >= 3 ? use : col.filter((l) => l.cls === 'ok');
    if (!base.length) { colGroups.push([]); return; }
    const st = { L: pct(base.map((l) => l.x0), 0.12), R: pct(base.map((l) => l.x1), 0.88) };
    const groups = groupColumn(col, st, P);
    for (const g of groups) {
      g.ok = g.lines.filter((l) => l.cls === 'ok');
      g.first = g.ok[0]; g.last = g.ok[g.ok.length - 1];
      const bb = bboxOf(g.ok);
      g.x0 = bb.x0; g.x1 = bb.x1; g.y0 = bb.y0; g.y1 = bb.y1;
      const big = g.ok.filter((l) => l.text.length >= 4);
      g.size = median((big.length ? big : g.ok).map((l) => l.h));
      g.col = ci; g.st = st; g.role = 'body';
      g.text = joinTexts(g.ok.map((l) => l.text));
      g.firstIndented = g.first.x0 - st.L > 0.7 * P;
      g.lastShort = g.last.x1 < st.R - 2.5 * P;
    }
    // roles
    groups.forEach((g, i) => {
      const prevG = groups[i - 1], nextG = groups[i + 1];
      const gapA = prevG ? g.first.cy - prevG.last.cy : Infinity, gapB = nextG ? nextG.first.cy - g.last.cy : Infinity;
      const edge = i === 0 || i === groups.length - 1;
      const single = g.ok.length === 1, short = g.text.length <= 100;
      const turn = isTurn(g.first.text); // a short dialogue line ("—¡NO!") is never a running header or a heading
      if (g.first.band && g.ok.length <= 2 && short && g.size < 1.2 * bodyH && (upperRatio(g.text) >= 0.5 || g.size <= bodyH)) { g.role = 'header'; return; } // a line cut out as a running header / page number
      if (edge && single && short && !turn && g.size < 1.25 * bodyH) {
        const gapOk = i === 0 ? gapB >= 1.4 * P : gapA >= 1.4 * P;
        const small = g.size <= 0.95 * bodyH;
        if (hasPageNum(g.text) || (g.first.band && (upperRatio(g.text) >= 0.7 || small)) || (groups.length >= 4 && upperRatio(g.text) >= 0.7 && g.size <= 1.1 * bodyH && gapOk)) { g.role = 'header'; return; }
      }
      if (g.size >= 1.25 * bodyH && g.ok.length <= 4 && !turn) { g.role = 'heading'; return; }
      const W2 = st.R - st.L;
      if ((prevG || nextG) && g.ok.length <= 3 && short && gapA >= 1.6 * P && gapB >= 1.6 * P && g.x1 - g.x0 <= 0.7 * W2 &&
          Math.abs((g.x0 + g.x1) / 2 - (st.L + st.R) / 2) <= 0.06 * W2 + P && !startsLow(g.text) && !turn) g.role = 'heading';
    });
    colGroups.push(groups);
  });

  // merge pass 1 (same column): a sentence interrupted by a gap (figure, odd spacing) continues
  const sizeOk = (a, b) => Math.max(a.size, b.size) / Math.max(1, Math.min(a.size, b.size)) <= 1.4;
  for (const groups of colGroups) {
    for (let i = 1; i < groups.length; i++) {
      const a = groups[i - 1], b = groups[i];
      if (a.role !== 'body' || b.role !== 'body' || !sizeOk(a, b)) continue;
      if (!endsTerminal(a.last.text) && startsLow(b.first.text) && b.first.cy - a.last.cy > 1.35 * P && b.first.cy - a.last.cy <= 2.6 * P) { // (only across a real gap: at normal line spacing the split was deliberate)
        a.lines = a.lines.concat(b.lines);
        a.ok = a.ok.concat(b.ok); a.last = b.last; a.y1 = b.y1; a.x0 = Math.min(a.x0, b.x0); a.x1 = Math.max(a.x1, b.x1);
        a.text = joinTexts(a.ok.map((l) => l.text)); a.lastShort = b.lastShort;
        groups.splice(i, 1); i--;
      }
    }
  }

  // build flat, reading-ordered paragraph objects; merge across columns (bottom of left page -> top of right page)
  const items = [];
  const mk = (g) => ({ role: g.role, size: g.size, segs: [{ lines: g.lines, ok: g.ok }], col: g.col, first: g.first, last: g.last, firstIndented: g.firstIndented, lastShort: g.lastShort, small: g.size < 0.85 * bodyH });
  let tail = null; // last non-footnote body paragraph of the previous column
  colGroups.forEach((groups, ci) => {
    const colItems = groups.map(mk);
    let firstBody = colItems.find((it) => it.role !== 'header');
    if (tail && firstBody && firstBody.role === 'body' && tail.col === ci - 1 && sizeOk(tail, firstBody)) {
      const endsT = endsTerminal(tail.last.text);
      if (!endsT && !DASH_TURN.test(firstBody.first.text) && (startsLow(firstBody.first.text) || (!firstBody.firstIndented && !tail.lastShort))) {
        tail.segs.push(...firstBody.segs);
        tail.last = firstBody.last;
        tail.lastShort = firstBody.lastShort;
        tail.col = ci;
        colItems.splice(colItems.indexOf(firstBody), 1);
        firstBody = null;
      }
    }
    for (const it of colItems) items.push(it);
    const bodies = colItems.filter((it) => it.role === 'body' && !it.small);
    if (bodies.length) tail = bodies[bodies.length - 1];
    else if (!(tail && tail.col === ci)) tail = null; // an empty column must not link its neighbours
  });
  // keep items in reading order even though merged ones were appended to an earlier item
  // (items already follow column order; merged paragraphs sit at their first segment)

  // pitch conversion factor for lines where no baseline spacing exists (single-line paragraphs)
  const ratios = [];
  for (const it of items) {
    const d = it.segs.flatMap((s) => linePitches(s.lines));
    it.diffs = d;
    const sz = median(it.segs.flatMap((s) => s.ok.map((l) => l.h)));
    if (d.length >= 2 && sz) ratios.push(median(d) / sz);
  }
  const K = ratios.length ? median(ratios) : 1.2;

  const paragraphs = [];
  for (const it of items.flatMap(splitLong)) {
    const segs = it.segs.filter((s) => s.ok.length).map((s) => ({
      bbox: bboxOf(s.ok), lines: s.lines.length, text: joinTexts(s.ok.map((l) => l.text))
    }));
    if (!segs.length) continue;
    const okAll = it.segs.flatMap((s) => s.ok);
    const text = joinTexts(segs.map((s) => s.text));
    const clen = okAll.reduce((a, l) => a + l.text.length, 0) || 1;
    const conf = okAll.reduce((a, l) => a + l.conf * l.text.length, 0) / clen;
    const compact = text.replace(/\s/g, '');
    if (it.role === 'body') {
      const nL = (text.match(/\p{L}/gu) || []).length;
      // numbers alone / junk are not body text (a short dialogue turn such as "—Sí." is)
      if (conf < 32 || (nL < 3 && !(nL >= 1 && (isTurn(text) || (nL >= 2 && conf >= 70))))) continue;
    } else if (conf < 28 || (it.role === 'heading' && !/\p{L}/u.test(compact))) continue;
    const sz = median(okAll.map((l) => l.h));
    const pitch = it.diffs.length ? median(it.diffs) : sz * K;
    const bb = bboxOf(segs.map((s) => ({ x0: s.bbox.x0, y0: s.bbox.y0, x1: s.bbox.x1, y1: s.bbox.y1 })));
    const rd = (v, m) => Math.max(0, Math.min(m, Math.round(v)));
    const fix = (b) => ({ x0: rd(b.x0, W), y0: rd(b.y0, H), x1: rd(b.x1, W), y1: rd(b.y1, H) });
    paragraphs.push({
      text, bbox: fix(bb), lines: segs.reduce((a, s) => a + s.lines, 0), confidence: Math.round(conf),
      pitch: Math.round(pitch * 10) / 10, role: it.role,
      segs: segs.map((s) => ({ bbox: fix(s.bbox), lines: s.lines, text: s.text }))
    });
  }
  const bp = paragraphs.filter((p) => p.role === 'body').map((p) => p.pitch);
  return { paragraphs, pitch: median(bp.length ? bp : paragraphs.map((p) => p.pitch)) };
}

/* ───────────── result cache + job running ───────────── */
const cache = new Map(); // key -> result (insertion order = LRU order)
const inflight = new Map();
function cacheGet(k) {
  const v = cache.get(k);
  if (v) { cache.delete(k); cache.set(k, v); }
  return v;
}
function cacheSet(k, v) {
  cache.delete(k);
  cache.set(k, v);
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
}

// Two FNV-style 32-bit hashes over (a sample of) the bytes, plus the length; collisions are vanishingly unlikely.
async function hashBlob(blob) {
  const u = new Uint8Array(await blob.arrayBuffer());
  const n = u.length, step = Math.max(1, Math.floor(n / 262144));
  let h1 = 0x811c9dc5, h2 = 0x9747b28c;
  const eat = (v) => { h1 = Math.imul(h1 ^ v, 16777619); h2 = Math.imul(h2 ^ v, 0x5bd1e995) ^ (h2 >>> 15); };
  for (let i = 0; i < n; i += step) eat(u[i]);
  for (let i = Math.max(0, n - 256); i < n; i++) eat(u[i]);
  return (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36) + '.' + n;
}

async function ocrImage(blob, lang) {
  const P = globalThis.__STT_PROF, T = () => performance.now(); // dev-only profiling hook (tests/ocr), absent in the extension
  if (P) { P.tiles = []; P.t = {}; }
  const pool = getPool(lang);
  let t0 = T();
  const bmp = await createImageBitmap(blob);
  try {
    if (P) { P.t.decode = T() - t0; t0 = T(); }
    const flat = flattenBg(bmp);
    const src = flat || bmp; // what everything below reads pixels from
    if (flat) blob = null; // the original bytes no longer match the pixels we read
    if (P) { P.t.flatten = T() - t0; P.flat = !!flat; t0 = T(); }
    const an = analyze(src);
    if (an.blank) return { ok: true, paragraphs: [], lang, tiles: 0, scaled: 1, pitch: 0 };
    const plan = planTiles(an, pool.cap);
    if (P) { P.t.analyze = T() - t0; t0 = T(); }
    let tiles = plan.tiles, scaled = plan.f;
    let raw = await readTiles(lang, src, blob, an, tiles);
    if (P) { P.t.read = T() - t0; t0 = T(); }
    const miss = findMissing(plan, raw);
    if (miss.length) {
      const more = await readTiles(lang, src, blob, an, miss);
      raw = raw.concat(more.map((l) => { l.pid = 'r' + l.pid; return l; }));
      if (P) { P.t.recover = T() - t0; P.recovered = miss.length; t0 = T(); }
    }
    let res = buildParagraphs(raw, bmp.width, bmp.height);
    if (P) { P.t.build = T() - t0; }
    if (!res.paragraphs.length) {
      // the estimate (or the layout) was off, or the text is sparse (posters, UI screenshots, memes):
      // read everything once more as one sparse tile, enlarged if the first try was not
      const f2 = plan.f > 1.2 ? 1 : Math.max(1, Math.min(2.5, Math.sqrt(PIXEL_BUDGET / (bmp.width * bmp.height))));
      tiles = [{ x: 0, y: 0, w: bmp.width, h: bmp.height, col: 0, psm: '11', f: Math.round(f2 * 100) / 100 }];
      scaled = tiles[0].f;
      if (P) P.fallback = true;
      res = buildParagraphs(await readTiles(lang, src, blob, an, tiles), bmp.width, bmp.height);
    }
    return { ok: true, paragraphs: res.paragraphs, lang, tiles: tiles.length, scaled, pitch: Math.round(res.pitch || plan.pitch || 0) };
  } finally { bmp.close(); }
}

async function runOcr({ image, lang }) {
  const t0 = performance.now();
  lang = lang || 'eng';
  const blob = await (await fetch(image)).blob();
  const key = (await hashBlob(blob)) + '|' + lang;
  const hit = cacheGet(key);
  if (hit) return { ...hit, cached: true, ms: Math.round(performance.now() - t0) };
  let job = inflight.get(key);
  if (!job) {
    job = ocrImage(blob, lang).then((r) => { if (r.ok) cacheSet(key, r); return r; }).finally(() => inflight.delete(key));
    inflight.set(key, job);
  }
  const r = await job;
  return { ...r, ms: Math.round(performance.now() - t0) };
}

// At most MAX_JOBS images at once (their tiles already share every worker); keeps memory bounded.
let active = 0;
const waitingJobs = [];
function schedule(fn) {
  return new Promise((res, rej) => {
    const run = () => {
      active++;
      fn().then(res, rej).finally(() => { active--; const n = waitingJobs.shift(); if (n) n(); });
    };
    if (active < MAX_JOBS) run(); else waitingJobs.push(run);
  });
}

chrome.runtime.onMessage.addListener((msg, _sender, send) => {
  if (!msg || msg.target !== 'offscreen') return;
  if (msg.type === 'ocr') {
    // A stuck recognise call must not block every later image: give up after OCR_TIMEOUT_MS and rebuild the workers.
    const job = () => {
      let timer;
      const timeout = new Promise((_, rej) => {
        timer = setTimeout(() => { killPool(msg.lang || 'eng'); rej(new Error(langPending ? 'Downloading the OCR language data is taking too long. Check your internet connection (English works offline).' : 'Reading the image took too long. Try a smaller area.')); }, OCR_TIMEOUT_MS);
      });
      return Promise.race([runOcr(msg), timeout])
        .catch((e) => ({ ok: false, error: String((e && e.message) || e) }))
        .finally(() => clearTimeout(timer)); // otherwise it would later kill a healthy pool
    };
    schedule(job).then(send);
    return true;
  }
  if (msg.type === 'prewarm') {
    prewarm(msg.lang || 'eng').catch(() => {}); // never blocks (or fails) an OCR request
    send({ ok: true });
    return false;
  }
});

// Idle shutdown: workers first (IDLE_MS), then the whole offscreen page (CLOSE_MS) so nothing stays in memory.
let lastActivity = Date.now();
chrome.runtime.onMessage.addListener((m) => { if (m && m.target === 'offscreen') lastActivity = Date.now(); }); // returns nothing: never answers
setInterval(() => {
  for (const [k, p] of [...pools]) if (!p.busy && Date.now() - p.last > IDLE_MS) killPool(k);
  if (!pools.size && !active && !waitingJobs.length && !langPending && Date.now() - lastActivity > CLOSE_MS && !(globalThis.sttTtsBusy && globalThis.sttTtsBusy())) {
    chrome.runtime.sendMessage({ target: 'background', type: 'offscreen-idle' }).catch(() => {});
  }
}, 60000);
