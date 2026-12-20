importScripts('langs.js');

// Content scripts remember the OCR language that worked per site in session storage (memory only, never on disk).
try { Promise.resolve(chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS' })).catch(() => {}); } catch (e) { /* older Chrome */ }

/* ───────────── settings ───────────── */
// Read once, then served from memory (every translation request used to hit storage).
let settingsCache = null, settingsVer = 0;
chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && ch.settings) { settingsCache = null; settingsVer++; } });
async function getSettings() {
  if (settingsCache) return settingsCache;
  const ver = settingsVer;
  const { settings } = await chrome.storage.local.get('settings');
  const fresh = { ...STT.DEFAULTS, ...(settings || {}) };
  if (ver === settingsVer) settingsCache = fresh; // a change that arrived while we were reading must not be overwritten by the older value
  return fresh;
}

chrome.runtime.onInstalled.addListener(async (details) => {
  if (details.reason === 'install') {
    try {
      const ui = STT.norm(chrome.i18n.getUILanguage()) || 'en';
      await chrome.storage.local.set({ settings: { ...STT.DEFAULTS, target: ui } });
    } catch (e) { console.warn('could not save the first settings (defaults are used):', e && e.message); }
  }
  // (re)built on every install/update; the callbacks read lastError so a duplicate or unsupported context never throws
  const made = () => void chrome.runtime.lastError;
  try {
    chrome.contextMenus.removeAll(() => {
      void chrome.runtime.lastError;
      chrome.contextMenus.create({ id: 'stt-page', title: 'Translate / restore this page', contexts: ['page'] }, made);
      chrome.contextMenus.create({ id: 'stt-selection', title: 'Translate selected text', contexts: ['selection'] }, made);
      chrome.contextMenus.create({ id: 'stt-image', title: 'Translate text in this image', contexts: ['image'] }, made);
      chrome.contextMenus.create({ id: 'stt-snip', title: 'Select an area to translate…', contexts: ['page', 'image', 'video'] }, made);
      chrome.contextMenus.create({ id: 'stt-read', title: 'Read aloud', contexts: ['page', 'selection'] }, made);
    });
  } catch (e) { console.warn('context menus unavailable:', e && e.message); }
});

/* ───────────── talking to tabs ───────────── */
async function injectInto(tabId) {
  try {
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['langs.js', 'speech.js', 'content.js'] });
  } catch (e) {
    const m = String((e && e.message) || e);
    if (/file:/i.test(m) || /file URLs?/i.test(m)) throw new Error('For local files, turn on "Allow access to file URLs" for this extension on the extensions page.');
    if (/cannot access|cannot be scripted|extensions gallery|missing host permission|error page|chrome-error|devtools|No tab with id|frame with id/i.test(m)) {
      throw new Error('The browser does not let extensions run on this page (browser pages, the web store, the built-in PDF viewer, some error pages).');
    }
    throw e;
  }
}

async function sendToTab(tabId, msg, opts) {
  try {
    return await chrome.tabs.sendMessage(tabId, msg, opts);
  } catch (e) {
    if (/Receiving end does not exist|Could not establish connection/i.test(String(e && e.message))) {
      await injectInto(tabId); // page was open before the extension was installed/reloaded
      await new Promise((r) => setTimeout(r, 150));
      return await chrome.tabs.sendMessage(tabId, msg, opts);
    }
    throw e;
  }
}

async function tabStatus(tabId) {
  try { return await sendToTab(tabId, { type: 'status' }, { frameId: 0 }); } catch (e) { return null; }
}

async function tabAction(tabId, action) {
  if (action === 'toggle') {
    const st = await tabStatus(tabId);
    action = st && st.active ? 'stop' : 'start';
  }
  if (action === 'start' || action === 'stop') {
    await setTabActive(tabId, action === 'start');
    return sendToTab(tabId, { type: action }); // every frame
  }
  if (action === 'snip') return sendToTab(tabId, { type: 'snip' }, { frameId: 0 });
  if (action === 'read') return sendToTab(tabId, { type: 'read' }, { frameId: 0 }); // a selection if there is one, else the text on the screen; again = pause/resume
  if (action === 'rescan') return sendToTab(tabId, { type: 'rescan' }, { frameId: 0 });
}

async function setTabActive(tabId, active) {
  const key = 'active:' + tabId;
  if (active) await chrome.storage.session.set({ [key]: true });
  else await chrome.storage.session.remove(key);
  try {
    await chrome.action.setBadgeText({ tabId, text: active ? 'ON' : '' });
    if (active) await chrome.action.setBadgeBackgroundColor({ tabId, color: '#2740C9' });
  } catch (e) { /* tab gone */ }
}

chrome.tabs.onRemoved.addListener((tabId) => chrome.storage.session.remove('active:' + tabId));

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (!tab || !tab.id) return;
  const action = { 'toggle-page': 'toggle', 'snip-area': 'snip', 'read-aloud': 'read' }[command];
  if (!action) return;
  try { await tabAction(tab.id, action); } catch (e) { console.warn(e); }
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (!tab || !tab.id) return;
  try {
    if (info.menuItemId === 'stt-page') await tabAction(tab.id, 'toggle');
    else if (info.menuItemId === 'stt-snip') await tabAction(tab.id, 'snip');
    else if (info.menuItemId === 'stt-read') await sendToTab(tab.id, { type: 'read', text: info.selectionText || '' }, { frameId: 0 });
    else if (info.menuItemId === 'stt-selection') await sendToTab(tab.id, { type: 'selection', text: info.selectionText }, { frameId: 0 });
    else if (info.menuItemId === 'stt-image') await sendToTab(tab.id, { type: 'image-src', src: info.srcUrl }, { frameId: 0 });
  } catch (e) { console.warn(e); }
});

/* ───────────── message router ───────────── */
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target === 'offscreen') return; // not for us
  const run = async () => {
    switch (msg.type) {
      case 'translate': return translateTexts(msg.texts, msg.sl || 'auto', msg.tl, msg.mode, msg.priority);
      case 'ocr-prewarm': // load the OCR engine/language ahead of the first image; never blocks on failure
        try {
          await ensureOffscreen();
          chrome.runtime.sendMessage({ target: 'offscreen', type: 'prewarm', lang: msg.lang }).catch(() => {});
        } catch (e) { /* the real OCR call will retry */ }
        return { ok: true };
      case 'offscreen-idle': // the OCR page has had nothing to do for a long time: close it to give its memory back
        if (msg.target === 'background' && sender.url === chrome.runtime.getURL('offscreen.html')) {
          try { await chrome.offscreen.closeDocument(); } catch (e) { /* already gone */ }
        }
        return { ok: true };
      case 'capture': return captureTab(sender.tab);
      case 'ocr': return ocr(msg);
      case 'tts-status': case 'tts-load': case 'tts-synth': case 'tts-remove': return ttsCall(msg); // the neural voice lives in the offscreen page
      case 'fetch-image': return fetchImage(msg.url);
      case 'tab-action': await tabAction(msg.tabId, msg.action); return { ok: true };
      case 'tab-status': return { ok: true, status: await tabStatus(msg.tabId) };
      case 'state': // top frame reports on/off
        if (sender.tab) {
          if (msg.active && msg.auto) { // started by the always-translate list: show the badge, but do not make the tab sticky
            try { await chrome.action.setBadgeText({ tabId: sender.tab.id, text: 'ON' }); await chrome.action.setBadgeBackgroundColor({ tabId: sender.tab.id, color: '#2740C9' }); } catch (e) { /* tab gone */ }
          } else await setTabActive(sender.tab.id, !!msg.active);
        }
        return { ok: true };
      case 'frame-init': {
        // A new document just loaded in some frame. Should it translate itself?
        // Yes if translation is on for this tab (it stays on while you browse in the tab,
        // unless "keep translating" is switched off) or the tab's site is on the always-translate list.
        if (!sender.tab) return { active: false };
        const tabId = sender.tab.id;
        const key = 'active:' + tabId;
        const s = await getSettings();
        let on = !!(await chrome.storage.session.get(key))[key];
        if (on && sender.frameId === 0 && s.keepOnNavigate === false) { await setTabActive(tabId, false); on = false; }
        let auto = false;
        if (!on) {
          try {
            const host = new URL(sender.tab.url || '').hostname; // the tab's address = the top page, also for iframes
            auto = on = !!host && (s.autoSites || []).includes(host);
          } catch (e) { /* no usable address */ }
        }
        return { active: on, auto };
      }
      default: return undefined;
    }
  };
  run().then(sendResponse, (e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
  return true;
});

/* ───────────── screenshots ───────────── */
let lastCapture = 0;
let captureChain = Promise.resolve();

// Screenshots are PNG (lossless, best for OCR) at device resolution: ~8 Mpx on a 4K screen, ~33 Mpx on 8K. Those are too
// big to pass around (messages are limited to 64 MB, decoding costs ~4 bytes per pixel in every hop), so anything over
// MAX_SHOT_PIXELS is scaled down here. content.js measures scale as naturalWidth / innerWidth, so it adapts by itself.
const MAX_SHOT_PIXELS = 16e6;
const MAX_SHOT_CHARS = 36e6; // data-URL length that still fits comfortably in a message

function pngSize(dataUrl) { // width/height from the PNG header, without decoding
  try {
    const i = dataUrl.indexOf(',');
    const b = atob(dataUrl.slice(i + 1, i + 33)); // first 24 bytes
    if (b.charCodeAt(1) !== 0x50 || b.charCodeAt(2) !== 0x4e || b.charCodeAt(3) !== 0x47) return null;
    const u32 = (o) => ((b.charCodeAt(o) << 24) | (b.charCodeAt(o + 1) << 16) | (b.charCodeAt(o + 2) << 8) | b.charCodeAt(o + 3)) >>> 0;
    return { w: u32(16), h: u32(20) };
  } catch (e) { return null; }
}

function toBase64(u8) {
  let bin = '';
  for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(bin);
}

async function fitShot(dataUrl) {
  const sz = pngSize(dataUrl);
  if (sz && sz.w * sz.h <= MAX_SHOT_PIXELS && dataUrl.length <= MAX_SHOT_CHARS) return dataUrl;
  try {
    const bmp = await createImageBitmap(await (await fetch(dataUrl)).blob());
    try {
      const k = Math.min(1, Math.sqrt(MAX_SHOT_PIXELS / (bmp.width * bmp.height)));
      const w = Math.max(1, Math.round(bmp.width * k)), h = Math.max(1, Math.round(bmp.height * k));
      const cv = new OffscreenCanvas(w, h);
      const cx = cv.getContext('2d');
      cx.imageSmoothingQuality = 'high';
      cx.drawImage(bmp, 0, 0, w, h);
      let type = 'image/png', blob = k < 1 ? await cv.convertToBlob({ type }) : null;
      if (!blob || blob.size * 1.4 > MAX_SHOT_CHARS) { type = 'image/jpeg'; blob = await cv.convertToBlob({ type, quality: 0.93 }); } // last resort for photo-like giants
      return 'data:' + type + ';base64,' + toBase64(new Uint8Array(await blob.arrayBuffer()));
    } finally { bmp.close(); }
  } catch (e) {
    console.warn('could not downscale the screenshot, sending it as is:', e && e.message);
    return dataUrl;
  }
}

function captureError(e) {
  const m = String((e && e.message) || e);
  if (/cannot access|activeTab|permission|chrome:\/\/|extensions gallery/i.test(m)) return 'The browser does not allow screenshots of this page (browser pages, the web store, or a site where extension access is restricted). On a normal page, set the extension\'s site access to "On all sites".';
  if (/No window|window.*(minimi|closed)|not.*visible/i.test(m)) return 'The browser window is minimized or closed, so the screen cannot be captured.';
  if (/MAX_CAPTURE|quota|rate/i.test(m)) return 'Screen capture is being used too quickly. Wait a second and try again.';
  return 'Could not capture the screen: ' + m;
}

function captureTab(tab) {
  if (!tab || tab.id == null) return Promise.resolve({ ok: false, error: 'No tab to capture.' });
  // captureVisibleTab photographs whatever tab is in front, not the tab that asked.
  // If the user switched tabs meanwhile, refuse instead of returning the wrong page.
  const isFront = async () => {
    try { const t = await chrome.tabs.get(tab.id); return t.active && t; } catch (e) { return false; }
  };
  const hiddenReply = { ok: false, hidden: true, error: 'This tab is in the background.' };
  const job = async () => {
    const wait = lastCapture + 600 - Date.now(); // Chrome allows ~2 captures per second
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    for (let i = 0; i < 3; i++) {
      try {
        const front = await isFront();
        if (!front) return hiddenReply;
        const dataUrl = await chrome.tabs.captureVisibleTab(front.windowId, { format: 'png' });
        lastCapture = Date.now();
        if (!(await isFront())) return hiddenReply; // switched away while the shot was being taken
        return { ok: true, dataUrl: await fitShot(dataUrl) };
      } catch (e) {
        lastCapture = Date.now();
        if (!/MAX_CAPTURE|quota|rate/i.test(String((e && e.message) || e)) || i === 2) {
          return { ok: false, error: captureError(e) };
        }
        await new Promise((r) => setTimeout(r, 700 * (i + 1))); // quota: back off a little more each time
      }
    }
    return { ok: false, error: captureError('quota') };
  };
  captureChain = captureChain.then(job, job);
  return captureChain;
}

const MAX_IMAGE_BYTES = 40 * 1024 * 1024;
async function fetchImage(url) {
  if (/^data:image\//i.test(url)) return { ok: true, dataUrl: url };
  if (/^blob:/i.test(url)) throw new Error('This image is private to its page and cannot be downloaded separately. Use area select (Alt+Shift+S) instead.');
  let r;
  try {
    r = await fetch(url, { credentials: 'include', signal: AbortSignal.timeout(25000) });
  } catch (e) {
    if (e && e.name === 'TimeoutError') throw new Error('The image took too long to download.');
    throw new Error('Could not download the image (offline, blocked by a firewall or content blocker, or the site refuses it). Try area select (Alt+Shift+S).');
  }
  if (!r.ok) throw new Error('Image download failed (' + r.status + ')');
  const type = (r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (type && !/^image\//.test(type) && type !== 'application/octet-stream' && type !== 'binary/octet-stream') throw new Error('That link is not an image (' + type + ').');
  if (+r.headers.get('content-length') > MAX_IMAGE_BYTES) throw new Error('The image is too large to read (over 40 MB).');
  const buf = new Uint8Array(await r.arrayBuffer());
  if (buf.length > MAX_IMAGE_BYTES) throw new Error('The image is too large to read (over 40 MB).');
  return { ok: true, dataUrl: 'data:' + (type.startsWith('image/') ? type : 'image/png') + ';base64,' + toBase64(buf) };
}

/* ───────────── OCR (runs in an offscreen document) ───────────── */
const OFFSCREEN_URL = chrome.runtime.getURL('offscreen.html');
let creatingOffscreen = null;

async function hasOffscreen() {
  if (chrome.runtime.getContexts) { // Chrome 116+, the manifest minimum
    return (await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [OFFSCREEN_URL] })).length > 0;
  }
  return (await self.clients.matchAll()).some((c) => c.url === OFFSCREEN_URL);
}

async function ensureOffscreen() {
  if (!chrome.offscreen || !chrome.offscreen.createDocument) {
    throw new Error('This browser is too old for the OCR engine (needs Chrome, Edge, Brave, Opera or Vivaldi based on Chromium 116 or newer).');
  }
  if (await hasOffscreen()) return;
  if (!creatingOffscreen) {
    creatingOffscreen = chrome.offscreen
      .createDocument({
        url: 'offscreen.html',
        reasons: ['WORKERS'],
        justification: 'Runs the OCR engine (WebAssembly in web workers) to read text from images.'
      })
      .catch(async (e) => { if (!/single offscreen|already exist/i.test(String((e && e.message) || e)) || !(await hasOffscreen())) throw e; })
      .finally(() => { creatingOffscreen = null; });
  }
  await creatingOffscreen;
}

// The neural voice engine (tts-offscreen.js) shares the offscreen page with the OCR engine.
async function ttsCall(msg) {
  const keep = setInterval(() => { try { chrome.runtime.getPlatformInfo(() => void chrome.runtime.lastError); } catch (e) { /* ignore */ } }, 20000); // a long answer must not let Chrome stop this worker
  try {
    let last;
    for (let i = 0; i < 3; i++) {
      await ensureOffscreen();
      try {
        const r = await chrome.runtime.sendMessage({ ...msg, target: 'offscreen' });
        if (r !== undefined) return r;
        last = new Error('The voice engine did not answer.');
      } catch (e) { last = e; }
      await new Promise((r) => setTimeout(r, 400 * (i + 1)));
    }
    return { ok: false, error: 'The voice engine could not be reached: ' + String((last && last.message) || last) };
  } finally { clearInterval(keep); }
}

async function ocr(msg) {
  const payload = { target: 'offscreen', type: 'ocr', image: msg.image, lang: msg.lang || 'eng' };
  // A reply that takes over ~30 s (first use: language download, slow CPU) must not let Chrome stop this worker meanwhile:
  // any extension API call resets its idle timer.
  const keep = setInterval(() => { try { chrome.runtime.getPlatformInfo(() => void chrome.runtime.lastError); } catch (e) { /* ignore */ } }, 20000);
  try {
    let last;
    for (let i = 0; i < 3; i++) {
      await ensureOffscreen(); // also re-creates the page if it was closed (idle shutdown, crash) since the last call
      try {
        const r = await chrome.runtime.sendMessage(payload);
        if (r !== undefined) return r;
        last = new Error('The OCR engine did not answer.');
      } catch (e) { last = e; }
      await new Promise((r) => setTimeout(r, 400 * (i + 1))); // offscreen page still booting or just closed
    }
    return { ok: false, error: 'The OCR engine could not be reached: ' + String((last && last.message) || last) + '. Reload the extension and try again.' };
  } finally { clearInterval(keep); }
}


/* ───────────── translation ─────────────
 * translateTexts(texts, sl, tl, mode, priority)
 *   mode undefined : plain text in, plain text out.
 *   mode 'html'    : each text is an HTML fragment (text, entities, <a i="N">, <br>); the answer is a translated fragment.
 *   priority       : 'low' queues behind everything else; anything else is 'high'.
 * Consecutive items are packed into one document (<p i="k">…</p> wrappers) so Google translates them with context,
 * and split back by the wrappers. Broken wrappers => the affected items are re-translated one by one.
 */
const PACK_CHARS = 4500;  // characters of one packed document (one q)
const REQ_CHARS = 5000;   // characters of one HTTP request (several q)
const MAX_CONN = 6;       // parallel HTTP requests

/* ── L1 (memory) + L2 (chrome.storage.local, segmented, ~4 MB) cache ──
 * L2 is a set of segments 'sttc1:<n>' (<=128 KB each, at most 32 of them). New entries go to the newest segment, so a save
 * rewrites only that one. The oldest segment is dropped when there are too many; entries that are hit while their segment is
 * old are copied forward, which makes it an LRU. Keys are hashes, so page text is not stored twice. */
const cache = new Map(); // L1: 'sl|tl|m|text' -> {t, d}
const CACHE_MAX = 8000;
const SEG_PREFIX = 'sttc1:', SEG_BYTES = 128 * 1024, MAX_SEGS = 32, PROMOTE_AGE = 20;
const segs = new Map();  // n -> {m: Map(id -> [t, d]), bytes}
const segOf = new Map(); // id -> n
const dirtySegs = new Set(), droppedSegs = new Set();
let activeSeg = 0, persistOn = true, cacheLoaded = null, saveTimer = null, firstDirty = 0;

const cacheKey = (sl, tl, m, t) => sl + '|' + tl + '|' + m + '|' + t;

function h53(str) { // cyrb53
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}
const hashId = (k) => h53(k).toString(36) + '.' + k.length.toString(36);
function byteLen(s) { let n = 0; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); n += c < 0x80 ? 1 : c < 0x800 ? 2 : 3; } return n; }

function newSeg(n) { const s = { m: new Map(), bytes: 0 }; segs.set(n, s); return s; }

// "Remember translations" switched in the popup: apply right away (off = wipe what is on disk).
chrome.storage.onChanged.addListener(async (ch, area) => {
  if (area !== 'local' || !ch.settings) return;
  const want = !(ch.settings.newValue && ch.settings.newValue.persistCache === false);
  if (want === persistOn) return;
  await loadCache();
  persistOn = want;
  if (!want) {
    clearTimeout(saveTimer); firstDirty = 0;
    segs.clear(); segOf.clear(); dirtySegs.clear(); droppedSegs.clear();
    const all = await chrome.storage.local.get(null);
    const keys = Object.keys(all).filter((k) => k.startsWith(SEG_PREFIX));
    if (keys.length) chrome.storage.local.remove(keys).catch(() => {});
  } else if (!segs.has(activeSeg)) newSeg(activeSeg);
});

function loadCache() {
  if (!cacheLoaded) {
    cacheLoaded = (async () => {
      try {
        chrome.storage.session.remove('tcache').catch(() => {}); // old non-persistent cache
        const all = await chrome.storage.local.get(null);
        persistOn = !(all.settings && all.settings.persistCache === false);
        const keys = Object.keys(all).filter((k) => k.startsWith(SEG_PREFIX));
        if (!persistOn) { if (keys.length) chrome.storage.local.remove(keys).catch(() => {}); return; }
        keys.map((k) => +k.slice(SEG_PREFIX.length)).filter(Number.isFinite).sort((a, b) => a - b).forEach((n) => {
          const s = newSeg(n);
          for (const e of all[SEG_PREFIX + n] || []) {
            if (!Array.isArray(e) || typeof e[1] !== 'string') continue;
            s.m.set(e[0], [e[1], e[2] || null]); s.bytes += byteLen(e[0]) + byteLen(e[1]) + 12;
            segOf.set(e[0], n);
          }
          activeSeg = Math.max(activeSeg, n);
        });
        if (!segs.has(activeSeg)) newSeg(activeSeg);
      } catch (e) { console.warn('cache load failed', e); }
    })();
  }
  return cacheLoaded;
}

function scheduleSave() {
  if (!firstDirty) firstDirty = Date.now();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushCache, Math.min(2500, Math.max(200, firstDirty + 10000 - Date.now()))); // debounced, never later than 10 s after the first change
}
async function flushCache() {
  firstDirty = 0;
  const items = {};
  for (const n of dirtySegs) { const s = segs.get(n); if (s) items[SEG_PREFIX + n] = [...s.m].map(([id, [t, d]]) => [id, t, d]); }
  dirtySegs.clear();
  const rm = [...droppedSegs].map((n) => SEG_PREFIX + n); droppedSegs.clear();
  const names = Object.keys(items).map((k) => +k.slice(SEG_PREFIX.length));
  try {
    if (rm.length) await chrome.storage.local.remove(rm);
    if (Object.keys(items).length) await chrome.storage.local.set(items);
  } catch (e) {
    console.warn('cache save failed', e && e.message);
    names.forEach((n) => dirtySegs.add(n));
    dropOldestSegs(Math.ceil(segs.size / 2)); // most likely over quota: make room
    scheduleSave();
  }
}
function dropOldestSegs(count) {
  const order = [...segs.keys()].sort((a, b) => a - b);
  for (const n of order) {
    if (count <= 0 || n === activeSeg) break;
    for (const id of segs.get(n).m.keys()) if (segOf.get(id) === n) segOf.delete(id);
    segs.delete(n); dirtySegs.delete(n); droppedSegs.add(n); count--;
  }
}

function l2Put(id, v) {
  const s = segs.get(activeSeg) || newSeg(activeSeg);
  if (segOf.get(id) === activeSeg) s.m.delete(id);
  s.m.set(id, [v.t, v.d || null]); s.bytes += byteLen(id) + byteLen(v.t) + 12;
  segOf.set(id, activeSeg); dirtySegs.add(activeSeg);
  if (s.bytes >= SEG_BYTES) { activeSeg++; newSeg(activeSeg); dropOldestSegs(segs.size - MAX_SEGS); }
  scheduleSave();
}
function l2Get(id) {
  const n = segOf.get(id);
  if (n === undefined) return null;
  const e = segs.get(n) && segs.get(n).m.get(id);
  if (!e) { segOf.delete(id); return null; }
  const v = { t: e[0], d: e[1] };
  if (activeSeg - n >= PROMOTE_AGE) l2Put(id, v); // keep what is still used
  return v;
}

function cacheGet(k) {
  let v = cache.get(k);
  if (v) { cache.delete(k); cache.set(k, v); return v; }
  if (!persistOn) return null;
  v = l2Get(hashId(k));
  if (v) { if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value); cache.set(k, v); }
  return v;
}
function cacheSet(k, v) {
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.delete(k); cache.set(k, v);
  if (persistOn && v.t.length <= 20000) l2Put(hashId(k), v);
}

/* ── HTTP: 6 parallel connections, 'high' jumps ahead of 'low', backoff with jitter ── */
let activeConn = 0, slowUntil = 0;
const qHigh = [], qLow = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function schedule(fn, prio) {
  return new Promise((resolve, reject) => { (prio === 'low' ? qLow : qHigh).push({ fn, resolve, reject }); pump(); });
}
function pump() {
  while (activeConn < MAX_CONN) {
    const j = qHigh.shift() || qLow.shift();
    if (!j) return;
    activeConn++;
    Promise.resolve().then(j.fn).then(j.resolve, j.reject).finally(() => { activeConn--; pump(); });
  }
}

async function httpJson(url, init, prio, tries) {
  let last;
  for (let i = 0; i < tries; i++) {
    const wait = slowUntil - Date.now();
    if (wait > 0) await sleep(Math.min(wait, 8000)); // someone just got a 429: everybody slows down
    let retryAfter = 0;
    try {
      const res = await schedule(async () => {
        const r = await fetch(url, { ...init, signal: AbortSignal.timeout(20000) });
        return r.ok ? { ok: true, j: await r.json() } : { ok: false, status: r.status, ra: parseFloat(r.headers.get('retry-after')) };
      }, prio);
      if (res.ok) return res.j;
      last = new Error('Translation service answered ' + res.status); last.status = res.status;
      retryAfter = res.ra > 0 ? Math.min(res.ra, 8) * 1000 : 0;
      if (res.status !== 429 && res.status < 500) { last.fatal = true; throw last; }
    } catch (e) { last = e; if (e.fatal) throw e; }
    if (i < tries - 1) {
      const d = Math.max(retryAfter, Math.min(6000, 500 * 2 ** i) * (0.6 + Math.random() * 0.8)); // exponential, +-40% jitter
      if (last.status === 429) slowUntil = Math.max(slowUntil, Date.now() + d);
      await sleep(d);
    }
  }
  throw netFriendly(last);
}

// fetch() itself failing (offline, firewall/proxy, a content blocker, timeout) says nothing useful on its own
function netFriendly(e) {
  if (e && !e.status && (e.name === 'TypeError' || e.name === 'TimeoutError' || e.name === 'AbortError' || /failed to fetch|network/i.test(e.message || ''))) {
    const n = new Error("Couldn't reach Google Translate (offline, a firewall/proxy or a content blocker?). Image reading still works offline; translation needs internet.");
    n.network = true;
    return n;
  }
  return e;
}

/* ── back ends: each takes q strings (format 'text' or 'html'), returns [{t, d}] aligned with them ── */
function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(code); } catch (x) { return m; }
    }
    return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }[e.toLowerCase()];
  });
}

async function viaApiKey(qs, fmt, c) {
  const body = { q: qs, target: c.tl, format: fmt };
  if (c.sl !== 'auto') body.source = c.sl;
  const j = await httpJson('https://translation.googleapis.com/language/translate/v2?key=' + encodeURIComponent(c.key), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  }, c.prio, 2);
  const tr = j && j.data && j.data.translations;
  if (!Array.isArray(tr) || tr.length !== qs.length) throw new Error('mismatch');
  return tr.map((x) => ({ t: fmt === 'html' ? x.translatedText : decodeEntities(x.translatedText), d: x.detectedSourceLanguage || null }));
}

const T_URL = {
  main: 'https://translate.googleapis.com/translate_a/t?client=gtx',
  alt: 'https://clients5.google.com/translate_a/t?client=dict-chrome-ex' // same API, other host; verified to accept format=html
};
async function viaFreeT(qs, fmt, c, host, tries) {
  const p = new URLSearchParams();
  qs.forEach((q) => p.append('q', q));
  const j = await httpJson(`${T_URL[host]}&sl=${encodeURIComponent(c.sl)}&tl=${encodeURIComponent(c.tl)}&dt=t&format=${fmt}`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: p.toString()
  }, c.prio, tries);
  if (!Array.isArray(j)) throw new Error('bad shape');
  let items; // sl=auto answers [text, lang] pairs, a fixed sl answers plain strings
  if (qs.length === 1 && j.length === 2 && typeof j[0] === 'string' && typeof j[1] === 'string') items = [[j[0], j[1]]];
  else items = j.map((x) => (Array.isArray(x) ? x : [x, null]));
  if (items.length !== qs.length || items.some((x) => typeof x[0] !== 'string')) throw new Error('mismatch');
  if (items.every((x) => !x[0])) throw new Error('empty');
  return items.map(([t, d], i) => ({ t: t || qs[i], d: d || null }));
}

async function viaFreeSingle(text, c) { // plain text only: this endpoint drops html tags
  const j = await httpJson(`https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(c.sl)}&tl=${encodeURIComponent(c.tl)}&dt=t`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'q=' + encodeURIComponent(text)
  }, c.prio, 2);
  if (!Array.isArray(j) || !Array.isArray(j[0])) throw new Error('bad response');
  return { t: j[0].map((s) => (s && s[0]) || '').join(''), d: typeof j[2] === 'string' ? j[2] : null };
}

async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; await fn(items[k], k); }
  }));
}

// api key (if any) -> free t endpoint -> free single endpoint per item (text only) -> alternative host
async function callBackend(qs, fmt, c) {
  if (c.key) {
    try { return await viaApiKey(qs, fmt, c); } catch (e) { console.warn('API key path failed, using free service:', e.message); }
  }
  let err;
  try { return await viaFreeT(qs, fmt, c, 'main', 3); } catch (e) { err = e; }
  if (fmt === 'text') {
    try {
      const out = new Array(qs.length);
      await pool(qs, 4, async (t, i) => { out[i] = await viaFreeSingle(t, c); });
      return out;
    } catch (e) { err = e; }
  }
  try { return await viaFreeT(qs, fmt, c, 'alt', 2); } catch (e) { throw err || e; }
}

/* ── html helpers ── */
const escHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const anchorSig = (s) => ((s.match(/<a i="\d+">/g) || []).sort().join('') + '/' + (s.match(/<\/a>/g) || []).length);
const stripAnchors = (s) => s.replace(/<\/?a\b[^>]*>/gi, '');

// Google adds spaces around tags, changes quotes/case, may invent tags: bring it back to the contract's shape.
function cleanFrag(s, tl) {
  s = s.replace(/\s*[\r\n]+\s*/g, ' ')
    .replace(/<\s*a\b[^>]*?\bi\s*=\s*["'“”]?\s*(\d+)[^>]*>/gi, '<a i="$1">')
    .replace(/<\s*\/\s*a\s*>/gi, '</a>')
    .replace(/<\s*br\b[^>]*>/gi, '<br>')
    .replace(/<(?!(?:a i="\d+"|\/a|br)>)[^>]*>/g, '')
    .replace(/&(?!(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);)/gi, '&amp;')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s*<br>\s*/g, '<br>')
    .replace(/<\/a>[ \t]+(?=[。，、；：！？．])/g, '</a>');
  s = /^fr/i.test(tl) ? s.replace(/<\/a>[ \t]+(?=[.,…])/g, '</a>') : s.replace(/<\/a>[ \t]+(?=[.,;:!?…)\]،؛؟])/g, '</a>');
  if (/^(ar|he|iw|fa|ur)/i.test(tl)) s = s.replace(/(?<=[\p{L}\p{N}])[ \t]+(?=[.،؛؟!?])/gu, ''); // "word ." -> "word." (the translator pads RTL punctuation)
  return s.replace(/[ \t]{2,}/g, ' ').trim();
}

/* ── protected tokens ──
 * URLs, e-mail addresses and Windows paths must come back exactly as they went in. Google "translates" words inside them
 * (soporte_tecnico@mi-empresa.co.uk -> technical_support@my-company.co.uk), drops backslashes, and in Japanese even
 * duplicates the path. So they are replaced by <span translate="no">U0</span> placeholders (verified to survive en/ru/ja/ar/de)
 * and put back afterwards. A reply that lost or repeated a placeholder is not used. Backslashes are sent as &#92; (the
 * endpoint eats a raw one in some contexts). */
const TOKEN_RE = new RegExp([
  '(?:https?|ftp):\\/\\/[^\\s<>"]+', 'www\\.[^\\s<>"]+',
  '[\\p{L}\\p{N}._%+-]+@[\\p{L}\\p{N}-]+(?:\\.[\\p{L}\\p{N}-]+)*\\.[A-Za-z]{2,}',
  '[A-Za-z]:(?:\\\\|&#92;)[^\\s<>]*',
  '(?<![\\p{L}\\p{N}@.-])[a-z0-9][a-z0-9-]*(?:\\.[a-z0-9-]+)*\\.(?:com|org|net|edu|gov|io|co|app|dev|info|biz|me|tv|ru|de|fr|es|it|uk|us|jp|cn|br|mx|ar|pt|nl|pl|se|ch|ca|au|in|kr)(?![\\p{L}\\p{N}-])(?:\\/[^\\s<>]*)?'
].join('|'), 'gu');

function trimToken(m) { // sentence punctuation after a URL is not part of it
  let end = m.length;
  while (end > 0) {
    const ch = m[end - 1];
    if (/[.,:!?)\]»”’]/.test(ch)) end--;
    else if (ch === ';' && !/&(?:amp|lt|gt|quot|#\d+)$/.test(m.slice(0, end - 1))) end--;
    else break;
  }
  return end;
}

// frag (escaped html) -> { s: what is sent, toks: [original text] }
function protectFrag(frag) {
  const toks = [];
  const s = frag.split(/(<[^>]*>)/).map((seg, i) => {
    if (i % 2 || !seg) return seg;
    return seg.replace(TOKEN_RE, (m, off, str) => {
      const end = trimToken(m);
      if (end < 4) return m;
      const tok = m.slice(0, end);
      toks.push({ text: tok, before: str[off - 1] || '', after: m.slice(end) + (str[off + m.length] || '') });
      return '<span translate="no">U' + (toks.length - 1) + '</span>' + m.slice(end);
    });
  }).join('').replace(/\\/g, '&#92;');
  return { s, toks };
}

// Puts the protected tokens back. null = the reply lost or repeated one (cannot be trusted)
function restoreFrag(out, toks, tl) {
  if (!toks.length) return out;
  const seen = new Set();
  let bad = false;
  const fr = /^fr/i.test(tl);
  out = out.replace(/(\s*)<\s*span\b[^>]*>\s*U\s*(\d+)\s*<\s*\/\s*span\s*>(\s*)/gi, (m, ws1, id, ws2) => {
    const t = toks[+id];
    if (!t || seen.has(+id)) { bad = true; return m; }
    seen.add(+id);
    // the translator pads tags with spaces; where the original had none (an opening bracket before, a full stop after) none is kept
    if (t.before && !/\s/.test(t.before)) ws1 = '';
    if (t.after && /^[.,;:!?…)\]»”’]/.test(t.after) && !(fr && /^[:;!?»]/.test(t.after))) ws2 = '';
    return ws1 + t.text + ws2;
  });
  if (bad || seen.size !== toks.length || /<\s*span\b/i.test(out)) return null;
  return out;
}

/* ── mixed-language batches ──
 * A packed document is detected as ONE language, so a French paragraph in a Spanish page came back as it went in.
 * Items that came back unchanged although they are long enough to be a real sentence are re-sent on their own (each
 * q is detected separately). */
const plainText = (h) => decodeEntities(h.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
// offline language check (Chrome's detector); null when unsure. Only long texts: short ones are unreliable.
function detectLang(text) {
  return new Promise((res) => {
    if (((text.match(/\p{L}/gu) || []).length) < 30) return res(null);
    try {
      chrome.i18n.detectLanguage(text.slice(0, 600), (r) => {
        const top = r && r.isReliable && r.languages && r.languages[0];
        res(top && top.percentage >= 70 ? STT.norm(top.language) : null);
      });
    } catch (e) { res(null); }
  });
}
const plainOf = (h) => decodeEntities(h.replace(/<[^>]*>/g, ' ')).replace(/[\s\p{P}\p{S}]+/gu, '').toLowerCase();
function looksUntranslated(src, out) {
  const p = plainOf(src);
  if (p !== plainOf(out)) return false;
  const txt = decodeEntities(src.replace(/<[^>]*>/g, ' '));
  const letters = (txt.match(/\p{L}/gu) || []).length;
  if (/[぀-ヿ㐀-鿿가-힯]/.test(txt)) return letters >= 4;
  return letters >= 12 && (txt.trim().match(/\s+/g) || []).length >= 2;
}

/* ── dialogue markers ──
 * A paragraph that starts with — – « " ' is a line of dialogue. Google often turns the dash into quotes or drops the marker,
 * which makes a conversation unreadable. The original opening marker is put back. */
const DASH_CH = '—–―‒';
const QUOTE_OPEN = '"“”„«»‹›‘’‚\'「『《';
const QUOTE_CLOSE = { '«': '»', '»': '«', '“': '”', '”': '”', '„': '“', '‘': '’', '’': '’', '‚': '‘', '"': '"', "'": "'", '「': '」', '『': '』', '《': '》', '‹': '›', '›': '‹' };
const QT_RE = /^(?:&quot;|&#39;|&#x27;|&ldquo;|&rdquo;|&laquo;|&raquo;|[“”„«»‹›‘’‚"'「」『』《》])/;
const CLOSERS = /(?:&quot;|&#39;|[”“»«›‘’"'」』》])(?![\p{L}\p{N}])/u; // not an apostrophe inside a word (I&#39;m)

// where the visible text of an html fragment starts (after <a i>, <br>, spaces)
function leadAt(h) {
  const m = /^(?:\s|<a i="\d+">|<br>)*/.exec(h);
  return m[0].length;
}
const decodeLead = (h) => { const m = /^(?:&[#\w]+;|.)/.exec(h); return m ? decodeEntities(m[0]) : ''; };

function fixDialogueLead(src, out, tl) {
  const sp = leadAt(src), op = leadAt(out);
  const sh = src.slice(sp);
  const sc = decodeLead(sh);
  if (!sc) return out;
  const cjk = /^(zh|ja|ko)/i.test(tl);
  const head = out.slice(0, op), body = out.slice(op);
  const oc = decodeLead(body);
  const isDash = (ch) => !!ch && (DASH_CH.includes(ch) || ch === '-');
  if (DASH_CH.includes(sc) || (sc === '-' && /^-\s/.test(sh))) {
    const spaced = /^.\s/.test(sh);
    if (isDash(oc)) return head + sc + (spaced ? ' ' : '') + body.replace(/^[—–―‒-]+\s*/, ''); // a hyphen or another dash (or two: ――) becomes the dash of the original, with its spacing
    if (QT_RE.test(body) && !cjk) { // dash -> quotes: back to a dash (the closing quote becomes the dash that ends the line)
      let rest = body.replace(QT_RE, '');
      const m = CLOSERS.exec(rest);
      if (m) {
        const before = rest.slice(0, m.index), after = rest.slice(m.index + m[0].length);
        if (!after.replace(/[\s.,;:!?…]+/g, '')) rest = before + after.trim();
        else if (/[—–―]/.test(sh.slice(1))) rest = before.replace(/[,]$/, '') + ' ' + sc + after.replace(/^[\s,]+/, '');
        else rest = before + after;
      }
      return head + sc + (spaced ? ' ' : '') + rest;
    }
    if (QT_RE.test(body) && cjk) return out; // 「…」 is how these languages write dialogue
    return head + sc + (spaced ? ' ' : '') + body;
  }
  if (QUOTE_OPEN.includes(sc)) {
    if (isDash(oc) || QT_RE.test(body)) return out;
    if (/&quot;|[“”„«»‹›"「」『』《》]/.test(body)) return out; // it quotes the speech somewhere else (reordered sentence): do not add a second pair
    // only dialogue: the closing quote must end the text or follow punctuation ("Smart" home is an emphasis, not speech)
    const close = QUOTE_CLOSE[sc];
    const text = decodeEntities(sh.replace(/<[^>]*>/g, ''));
    const ci = close ? text.indexOf(close, 1) : -1;
    if (ci < 0) return out;
    const prev = text[ci - 1], atEnd = !text.slice(ci + 1).replace(/[\s.,;:!?…]+/g, '');
    if (!(atEnd || /[,.!?…]/.test(prev) || /[,.;:]/.test(text[ci + 1] || ''))) return out; // «No sé», dijo / «¡Vamos!» gritó: speech, unlike "Smart" home
    const op2 = cjk ? '「' : sc, cl2 = cjk ? '」' : close;
    const esc = (ch) => (ch === '"' ? '&quot;' : ch);
    let r = body;
    if (atEnd) { if (!CLOSERS.test(r.slice(-8))) r = r.replace(/(\s*)$/, esc(cl2) + '$1'); }
    else {
      const k = r.search(/[,.!?…](?=\s|$)/);
      if (k < 0) return out; // nowhere to close it: better no quotes than a lone one
      r = r.slice(0, k + 1) + esc(cl2) + r.slice(k + 1);
    }
    return head + esc(op2) + r;
  }
  return out;
}

// Cut a long fragment at places that are outside <a>…</a>: after <br>, after a sentence, or at a space.
function splitHtml(h, max = 3500) {
  const parts = [];
  while (h.length > max) {
    let depth = 0, cutBr = -1, cutSent = -1, cutSp = -1, cut = -1;
    for (let i = 0; i < h.length; i++) {
      const ch = h[i];
      if (ch === '<') {
        const j = h.indexOf('>', i);
        if (j < 0) break;
        const tag = h.slice(i, j + 1);
        if (/^<a\b/i.test(tag)) depth++;
        else if (/^<\/a/i.test(tag)) depth = Math.max(0, depth - 1);
        else if (/^<br/i.test(tag) && depth === 0) { if (i < max) cutBr = j + 1; else if (cut < 0) cut = j + 1; }
        i = j;
      } else if (depth === 0) {
        if ('。！？'.includes(ch)) { if (i < max) cutSent = i + 1; else if (cut < 0) cut = i + 1; }
        else if (ch === ' ') {
          if (i < max) { if (/[.!?]/.test(h[i - 1] || '')) cutSent = i + 1; else cutSp = i + 1; } else if (cut < 0) cut = i + 1;
        }
      }
      if (i >= max && (cutBr > 0 || cutSent > 0 || cutSp > 0 || cut > 0)) break;
    }
    const lo = max * 0.4;
    const pick = [cutBr, cutSent, cutSp].find((x) => x >= lo) ?? [cutBr, cutSent, cutSp].filter((x) => x > 0).pop() ?? cut;
    if (!(pick > 0) || pick >= h.length) break;
    parts.push(h.slice(0, pick)); h = h.slice(pick);
  }
  parts.push(h);
  return parts;
}

// Split a translated packed document back into its items. Returns null if the wrappers are not intact.
function parsePacked(out, n) {
  const re = /<\s*p\b[^>]*?\bi\s*=\s*["'“”]?\s*(\d+)\s*["'“”]?[^>]*>/gi;
  const marks = [];
  let m;
  while ((m = re.exec(out))) marks.push({ id: +m[1], start: m.index, end: re.lastIndex });
  if (marks.length !== n) return null;
  if (out.slice(0, marks[0].start).replace(/<[^>]*>|\s/g, '')) return null;
  const parts = new Array(n);
  for (let k = 0; k < n; k++) {
    const seg = out.slice(marks[k].end, k + 1 < n ? marks[k + 1].start : out.length);
    const cut = seg.search(/<\s*\/\s*p\s*>/i);
    let body = seg;
    if (cut >= 0) {
      body = seg.slice(0, cut);
      if (seg.slice(cut).replace(/<[^>]*>|\s/g, '')) return null; // stray text between wrappers
    }
    const id = marks[k].id;
    if (!(id >= 0 && id < n) || parts[id] !== undefined) return null;
    parts[id] = body;
  }
  return parts;
}

/* Translates html fragments (already escaped) with context. Returns [{t: html, d}] aligned with frags.
 * htmlMode: the fragments may contain <a i>/<br> and the result must keep them. */
async function translatePacked(frags, c) {
  const out = new Array(frags.length);
  const groups = [];
  let cur = [], len = 0;
  frags.forEach((f, i) => {
    if (cur.length && len + f.length + 20 > PACK_CHARS) { groups.push(cur); cur = []; len = 0; }
    cur.push(i); len += f.length + 20;
  });
  if (cur.length) groups.push(cur);
  const reqs = [];
  let rc = [], rl = 0;
  for (const g of groups) {
    const gl = g.reduce((a, i) => a + frags[i].length + 20, 0);
    if (rc.length && rl + gl > REQ_CHARS) { reqs.push(rc); rc = []; rl = 0; }
    rc.push(g); rl += gl;
  }
  if (rc.length) reqs.push(rc);

  const prot = frags.map(protectFrag); // URLs/e-mails/paths are sent as placeholders
  const accept = (i, t, d) => { // validate one item; true when stored
    if (!t) return false;
    if (c.html && anchorSig(t) !== anchorSig(frags[i])) return false;
    out[i] = { t, d }; return true;
  };
  // null = a protected token was lost in the reply (the item is then translated again, without protection)
  const finish = (s, i, useProt = true) => {
    if (useProt) { s = restoreFrag(s, prot[i].toks, c.tl); if (s === null) return null; }
    return c.html ? cleanFrag(s, c.tl) : cleanFrag(s, c.tl).replace(/<br>/g, ' ').replace(/<[^>]*>/g, '').trim();
  };
  const rawOf = (i) => frags[i].replace(/\\/g, '&#92;');

  await Promise.all(reqs.map(async (rg) => {
    const qs = rg.map((g) => g.map((idx, k) => `<p i="${k}">${prot[idx].s}</p>`).join(''));
    const res = await callBackend(qs, 'html', c);
    const redo = [];
    rg.forEach((g, qi) => {
      const parts = parsePacked(res[qi].t, g.length);
      g.forEach((idx, k) => { if (!parts || !accept(idx, finish(parts[k], idx), res[qi].d)) redo.push(idx); });
    });
    // wrappers broken or an item lost its anchors: every such item on its own (never misaligned)
    const unprot = [];
    for (let a = 0; a < redo.length;) {
      let b = a, l = 0;
      while (b < redo.length && b - a < 40 && (b === a || l + frags[redo[b]].length < REQ_CHARS)) l += frags[redo[b++]].length;
      const ids = redo.slice(a, b);
      const single = await callBackend(ids.map((i) => prot[i].s), 'html', c);
      ids.forEach((idx, k) => {
        const t = finish(single[k].t, idx);
        if (t === null) { unprot.push(idx); return; }
        if (!accept(idx, t, single[k].d)) out[idx] = { t: t ? (c.html ? stripAnchors(t) : t) : frags[idx], d: single[k].d };
      });
      a = b;
    }
    if (unprot.length) { // the placeholders did not survive: plain translation of those items
      const single = await callBackend(unprot.map(rawOf), 'html', c);
      unprot.forEach((idx, k) => {
        const t = finish(single[k].t, idx, false);
        if (!accept(idx, t, single[k].d)) out[idx] = { t: t ? (c.html ? stripAnchors(t) : t) : frags[idx], d: single[k].d };
      });
    }
  }));

  // mixed languages: sentences that came back unchanged are asked again on their own (language detected per item)
  const sus = [];
  const known = (i) => STT.norm(out[i].d) || (c.sl !== 'auto' ? STT.norm(c.sl) : null); // the language the request was translated from
  await Promise.all(out.map(async (o, i) => {
    if (!o || STT.norm(o.d) === STT.norm(c.tl)) return;
    if (looksUntranslated(frags[i], o.t)) { sus.push(i); return; }
    // a long item whose own language is another than the one the request assumed (a Spanish page with a German paragraph)
    const k = known(i);
    if (!k || i > 300) return;
    const own = await detectLang(plainText(frags[i]));
    if (own && own !== k && own !== STT.norm(c.tl)) sus.push(i);
  }));
  sus.sort((a, b) => a - b);
  for (let a = 0; a < sus.length;) {
    let b = a, l = 0;
    while (b < sus.length && b - a < 20 && (b === a || l + frags[sus[b]].length < REQ_CHARS)) l += frags[sus[b++]].length;
    const ids = sus.slice(a, b);
    a = b;
    try {
      const rs = await callBackend(ids.map((i) => prot[i].s), 'html', { ...c, sl: 'auto' });
      ids.forEach((idx, k) => {
        const t = finish(rs[k].t, idx);
        if (t && !looksUntranslated(frags[idx], t) && (!c.html || anchorSig(t) === anchorSig(frags[idx]))) out[idx] = { t, d: rs[k].d };
      });
    } catch (e) { /* what we have is still a valid answer */ }
  }
  return out;
}

const wsOf = (t) => [/^\s*/.exec(t)[0], /\s*$/.exec(t)[0]];

async function translateHtmlItems(texts, c) {
  const units = [], spans = [];
  texts.forEach((t) => {
    const parts = t.trim().length > PACK_CHARS - 500 ? splitHtml(t.trim()) : [t.trim()];
    spans.push([units.length, parts.length]);
    units.push(...parts);
  });
  const res = await translatePacked(units, c);
  const sep = /^(zh|ja|th|km|lo|my)/i.test(c.tl) ? '' : ' ';
  return texts.map((t, i) => {
    const [from, n] = spans[i];
    const rs = res.slice(from, from + n);
    let h = rs[0].t;
    for (let k = 1; k < n; k++) h += (/<br>$/.test(h) ? '' : sep) + rs[k].t;
    const [lead, trail] = wsOf(t);
    h = fixDialogueLead(t.trim(), h, c.tl).replace(/([”"’]|&quot;)\s*[»«](?=\s*$)/, '$1'); // a stray « » left behind by the translator after it re-quoted the line
    return { t: lead + h + trail, d: rs[0].d };
  });
}

function splitLong(t, max = 3500) {
  const parts = [];
  while (t.length > max) {
    let cut = Math.max(t.lastIndexOf('. ', max), t.lastIndexOf('。', max), t.lastIndexOf('\n', max), t.lastIndexOf(' ', max));
    if (cut < max * 0.4) cut = max;
    parts.push(t.slice(0, cut + 1));
    t = t.slice(cut + 1);
  }
  if (t) parts.push(t);
  return parts;
}

// Plain text. Short single-line items are packed (with context); the rest goes the classic way.
async function translatePlainItems(texts, c) {
  const res = new Array(texts.length);
  const packIdx = [], restIdx = [];
  texts.forEach((t, i) => (t.length <= 1000 && !/[\r\n]/.test(t) ? packIdx : restIdx).push(i));
  const jobs = [];
  if (packIdx.length) {
    jobs.push(translatePacked(packIdx.map((i) => escHtml(texts[i].trim())), c).then((rs) => {
      packIdx.forEach((i, k) => {
        const [lead, trail] = wsOf(texts[i]);
        res[i] = { t: lead + decodeEntities(rs[k].t) + trail, d: rs[k].d };
      });
    }, async (e) => { // html format unusable right now: the classic plain-text chain has more fallbacks
      console.warn('packed translation failed, going one by one:', e && e.message);
      const rs = await translatePlainClassic(packIdx.map((i) => texts[i]), c);
      packIdx.forEach((i, k) => { res[i] = rs[k]; });
    }));
  }
  if (restIdx.length) jobs.push(translatePlainClassic(restIdx.map((i) => texts[i]), c).then((rs) => restIdx.forEach((i, k) => { res[i] = rs[k]; })));
  await Promise.all(jobs);
  return res;
}

async function translatePlainClassic(todo, c) {
  const units = todo.map((t) => (t.length > 4000 ? { long: true, t, parts: splitLong(t) } : { t }));
  const flat = [];
  units.forEach((u) => (u.long ? u.parts.forEach((p) => flat.push(p)) : flat.push(u.t)));
  const chunks = [];
  let cur = [], len = 0;
  for (const t of flat) {
    if (cur.length >= 40 || len + t.length > REQ_CHARS) { chunks.push(cur); cur = []; len = 0; }
    cur.push(t); len += t.length;
  }
  if (cur.length) chunks.push(cur);
  const got = new Map();
  await Promise.all(chunks.map(async (chunk) => {
    const rs = await callBackend(chunk, 'text', c);
    chunk.forEach((t, i) => got.set(t, rs[i]));
  }));
  return units.map((u) => {
    if (!u.long) return got.get(u.t);
    const rs = u.parts.map((p) => got.get(p));
    return { t: rs.map((r) => r.t).join(''), d: rs[0].d };
  });
}

/* ── entry point: cache -> in-flight dedupe -> translate ── */
const inflight = new Map(); // key -> promise of {t, d}

async function translateTexts(texts, sl, tl, mode, priority) {
  try {
    if (!Array.isArray(texts)) throw new Error('no texts');
    const html = mode === 'html';
    const m = html ? 'h2' : 't2'; // bumped when post-processing changed (cached answers of older versions are not reused)
    const [{ apiKey }] = await Promise.all([getSettings(), loadCache()]);
    const c = { sl, tl, html, key: (apiKey || '').trim(), prio: priority === 'low' ? 'low' : 'high' };
    const out = new Array(texts.length);
    let detected = null;
    const mine = new Map();   // key -> {key, text, idxs, resolve, reject, p}
    const others = new Map(); // key -> {idxs, p}: somebody else is already translating it
    texts.forEach((raw, i) => {
      const t = typeof raw === 'string' ? raw : String(raw == null ? '' : raw);
      if (!t.trim()) { out[i] = t; return; }
      const k = cacheKey(sl, tl, m, t);
      const hit = cacheGet(k);
      if (hit) { out[i] = hit.t; detected = detected || hit.d; return; }
      if (mine.has(k)) { mine.get(k).idxs.push(i); return; }
      if (others.has(k)) { others.get(k).idxs.push(i); return; }
      const fl = inflight.get(k);
      if (fl) { others.set(k, { idxs: [i], p: fl }); return; }
      const e = { key: k, text: t, idxs: [i] };
      e.p = new Promise((res, rej) => { e.resolve = res; e.reject = rej; });
      e.p.catch(() => {}); // waiters handle it; this keeps "unhandled rejection" quiet when there are none
      inflight.set(k, e.p);
      mine.set(k, e);
    });

    const list = [...mine.values()];
    if (list.length) {
      (async () => {
        try {
          const texts2 = list.map((e) => e.text);
          const rs = html ? await translateHtmlItems(texts2, c) : await translatePlainItems(texts2, c);
          list.forEach((e, i) => { cacheSet(e.key, rs[i]); e.resolve(rs[i]); });
        } catch (err) {
          list.forEach((e) => e.reject(err));
        } finally {
          list.forEach((e) => inflight.delete(e.key));
        }
      })();
    }
    const waits = [...list, ...others.values()];
    const results = await Promise.all(waits.map((e) => e.p));
    waits.forEach((e, i) => {
      const r = results[i];
      e.idxs.forEach((ix) => (out[ix] = r.t));
      detected = detected || r.d;
    });
    return { ok: true, translations: out, detected: STT.norm(detected) || detected };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}
