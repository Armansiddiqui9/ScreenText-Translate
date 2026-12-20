(() => {
  'use strict';
  if (window.__sttLoaded) return;
  window.__sttLoaded = true;

  const IS_TOP = window === window.top;
  const HOST_ID = '__stt_host__';
  const TITLE_FLAG = 'data-stt-title';
  const LETTER = /\p{L}/u;
  const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;
  const SKIP_SELECTOR =
    'script,style,noscript,template,textarea,input,select,option,code,pre,kbd,samp,[translate="no"],.notranslate,[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"]';

  let settings = { ...STT.DEFAULTS };
  let active = false;
  let detected = null; // language the page is written in, as reported by the translator
  let origTitle = null;
  const stats = { blocks: 0, images: 0, errors: 0, lastError: '', busy: '', lastScanFound: null };
  // Bumped every time translation starts or stops. Any async work that began in an older
  // epoch (e.g. a request for the previous target language) throws its result away.
  let epoch = 0;
  let orphaned = false; // the extension was reloaded/updated and this script lost its connection

  /* ───────────── helpers ───────────── */
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const nextFrames = (n) => new Promise((r) => { let i = 0; const f = () => (++i >= n ? r() : requestAnimationFrame(f)); requestAnimationFrame(f); });
  const visible = () => document.visibilityState === 'visible';

  function alive() { try { return !!(chrome.runtime && chrome.runtime.id); } catch (e) { return false; } }

  // The extension was reloaded: put the page back the way it was and go quiet.
  function orphan() {
    if (orphaned) return;
    orphaned = true;
    try { endRead(); closeCard(); } catch (e) { /* nothing left to stop */ } // the voice must not keep talking with nobody to stop it
    try { teardown(); } catch (e) { /* nothing left to clean */ }
  }

  function bg(msg) {
    return new Promise((res) => {
      const gone = { ok: false, error: 'The extension was reloaded. Refresh this page.' };
      if (!alive()) { orphan(); return res(gone); }
      try {
        chrome.runtime.sendMessage(msg, (r) => {
          const le = chrome.runtime.lastError;
          if (le) {
            if (/context invalidated/i.test(le.message)) orphan();
            res({ ok: false, error: le.message });
          } else res(r);
        });
      } catch (e) { orphan(); res(gone); }
    });
  }

  async function loadSettings() {
    try {
      const { settings: s } = await chrome.storage.local.get('settings');
      settings = { ...STT.DEFAULTS, ...(s || {}) };
    } catch (e) { /* extension reloaded */ }
  }

  const sameText = (a, b) => a.replace(/\s+/g, ' ').trim().toLowerCase() === b.replace(/\s+/g, ' ').trim().toLowerCase();

  // ── shared HTML helpers (used by both page text and image text for context-preserving 'html' translation) ──
  const escHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  // Parses a translated HTML fragment WITHOUT executing anything (DOMParser documents are inert).
  const parseHtml = (html) => new DOMParser().parseFromString('<body>' + html + '</body>', 'text/html').body;
  const htmlToText = (html) => parseHtml(html).textContent;

  async function pool(items, n, fn) {
    let i = 0;
    await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) { const k = i++; await fn(items[k], k); }
    }));
  }

  /* ───────────── which language is the picture in? ─────────────
     Reading Portuguese with the English model gives garbage, so in Auto mode we do not trust the
     browser's UI language. We use, in order: the user's choice, the page/translator's language,
     what we learned earlier on this page, and finally a quick local guess from the text itself. */
  let ocrGuess = null; // Tesseract language that worked for this page, e.g. "por+eng"

  const withEng = (t) => (!t || t === 'eng' ? 'eng' : t + '+eng');
  const ocrIsFixed = () => (settings.ocrLang && settings.ocrLang !== 'auto') || settings.source !== 'auto';

  function startingOcrLang() {
    if (settings.ocrLang && settings.ocrLang !== 'auto') return settings.ocrLang;
    if (settings.source !== 'auto') return withEng(STT.toTess(settings.source));
    if (ocrGuess) return ocrGuess;
    const hint = STT.norm(detected) || STT.norm(document.documentElement.lang);
    return withEng(hint && hint !== 'en' ? STT.toTess(hint) : null);
  }

  // The OCR language that worked is remembered per site for this browser session (chrome.storage.session: memory only),
  // and is NOT forgotten on page flips or navigation. The expensive "wrong language, read again" step therefore
  // happens at most once per site.
  const guessKey = () => 'ocrGuess:' + location.hostname;
  let guessReady = Promise.resolve(), lastPrewarm = null;
  function loadOcrGuess() {
    guessReady = (async () => {
      try {
        const k = guessKey();
        const o = await chrome.storage.session.get(k);
        if (o && o[k] && !ocrGuess) ocrGuess = o[k];
      } catch (e) { /* session storage is only reachable from content scripts if the background script opened it up */ }
    })();
    return guessReady;
  }
  function setOcrGuess(lang) {
    if (!lang || ocrGuess === lang) return;
    ocrGuess = lang;
    try { chrome.storage.session.set({ [guessKey()]: lang }).catch(() => {}); } catch (e) { /* not reachable */ }
    prewarmOcr();
  }
  // Cheap check before warming up the OCR engine at start: a big picture or canvas is on the page
  // (text-only pages should not spawn workers or download language data). runScan prewarms anyway once it finds a candidate.
  function mayHaveImageText() {
    for (const i of document.images) if (i.naturalWidth >= 200 && i.naturalHeight >= 120) return true;
    for (const c of document.querySelectorAll('canvas')) if (c.width >= 200 && c.height >= 120) return true;
    return false;
  }
  // Starts the OCR workers for the language we are about to need, so the first read does not pay for it.
  function prewarmOcr() {
    if (!IS_TOP || !settings.imageOcr) return;
    const l = startingOcrLang();
    if (l === lastPrewarm) return;
    lastPrewarm = l;
    bg({ type: 'ocr-prewarm', lang: l });
  }

  // Offline language check of the OCR text (Chrome's built-in detector). Text read with the wrong
  // model is half-garbage and is never "reliable", so we do not wait for that: any non-English language
  // that accounts for a meaningful share of the words is a candidate worth one more OCR attempt.
  // chrome.i18n.detectLanguage with a deadline (some Chromium forks never call back) -> { reliable, langs:[{c, p}] } or null
  function detectRaw(text) {
    return new Promise((res) => {
      let done = false;
      const fin = (v) => { if (!done) { done = true; clearTimeout(t); res(v); } };
      const t = setTimeout(() => fin(null), 800);
      try {
        chrome.i18n.detectLanguage(String(text).slice(0, 900), (r) => {
          void (chrome.runtime && chrome.runtime.lastError); // read it, so Chrome does not log an unchecked error
          const langs = ((r && r.languages) || []).map((x) => ({ c: STT.norm(x.language), p: x.percentage })).filter((x) => x.c);
          fin(r ? { reliable: !!r.isReliable, langs } : null);
        });
      } catch (e) { fin(null); }
    });
  }
  async function detectCandidate(text) {
    const r = await detectRaw(text);
    const langs = (r && r.langs) || [];
    if (langs[0] && langs[0].c === 'en' && langs[0].p >= 85) return null; // clearly English
    const cand = langs.find((x) => x.c !== 'en' && x.p >= 15 && STT.toTess(x.c));
    return cand ? cand.c : null;
  }
  const langBase = (c) => String(STT.norm(c) || '').split('-')[0];
  const letterCount = (t) => (String(t).match(/\p{L}/gu) || []).length;
  // Is this text already written in the target language? (offline check; only trusted for text that is long enough to judge,
  // and never when the user fixed the source language)
  async function isTargetLang(text) {
    if (settings.source !== 'auto' || letterCount(text) < 24) return false;
    const r = await detectRaw(text);
    const top = r && r.langs[0];
    return !!top && langBase(top.c) === langBase(settings.target) && (r.reliable || top.p >= 90);
  }

  // The translator must be told the language once we know it. With "auto" it judges each paragraph on its
  // own, and on half-garbled text it says "English" and leaves the real words untranslated.
  function slFor(lang) {
    if (settings.source !== 'auto') return settings.source;
    const primary = String(lang || '').split('+')[0];
    return primary && primary !== 'eng' ? STT.fromTess(primary) || 'auto' : 'auto';
  }

  // Canvas -> data URL without freezing the page: encode off the main thread, JPEG for big crops.
  function encodeCanvas(cv) {
    return new Promise((res, rej) => {
      const big = false; // always PNG: JPEG artifacts cost OCR accuracy, and accuracy matters more than the encode time
      cv.toBlob((b) => {
        cv.width = cv.height = 0; // free the pixels at once: a big crop is tens of MB
        if (!b) return rej(new Error('Could not prepare the image for reading'));
        const fr = new FileReader();
        fr.onload = () => res(fr.result);
        fr.onerror = () => rej(new Error('Could not prepare the image for reading'));
        fr.readAsDataURL(b);
      }, big ? 'image/jpeg' : 'image/png', 0.92);
    });
  }

  // An OCR paragraph: { text, bbox, lines, confidence, pitch, role, segs:[{bbox, lines, text}] } in the pixels of the image we sent.
  // Older/partial replies are completed here: one seg, pitch = height / lines, role 'body'.
  function normPara(p) {
    const b = p.bbox;
    const lines = Math.max(1, p.lines || 1);
    let segs = (Array.isArray(p.segs) ? p.segs : []).filter((s) => s && s.bbox && s.text);
    if (!segs.length) segs = [{ bbox: b, lines, text: p.text }];
    segs = segs.map((s) => ({ bbox: s.bbox, lines: Math.max(1, s.lines || 1), text: s.text }));
    const pitch = p.pitch > 0 ? p.pitch : (b.y1 - b.y0) / lines;
    return { ...p, lines, segs, pitch, role: p.role === 'heading' || p.role === 'header' ? p.role : 'body' };
  }

  async function ocrCall(image, lang) {
    const r = await bg({ type: 'ocr', image, lang });
    if (r && r.ok) r.paragraphs = (r.paragraphs || []).filter((p) => p && p.text && p.bbox).map(normPara);
    return r;
  }
  const ocrScore = (r) => (r && r.ok ? r.paragraphs.reduce((s, p) => s + p.text.length * (p.confidence || 50), 0) : -1);

  // A translated HTML fragment -> its text, one piece per <br>.
  function ocrSplitBr(html) {
    const parts = [''];
    const walk = (n) => {
      for (const c of n.childNodes) {
        if (c.nodeType === 3) parts[parts.length - 1] += c.nodeValue;
        else if (c.nodeName === 'BR') parts.push('');
        else if (c.nodeType === 1) walk(c);
      }
    };
    walk(parseHtml(html == null ? '' : html));
    return parts.map((s) => s.replace(/\s+/g, ' ').trim());
  }

  // Cuts text into pieces whose lengths follow `weights`, at a sentence end if one is close, else at a word boundary.
  function ocrSplitProportional(text, weights) {
    const n = weights.length, len = text.length, total = weights.reduce((a, b) => a + b, 0) || 1;
    const out = [];
    let pos = 0, acc = 0;
    for (let k = 0; k < n - 1; k++) {
      acc += weights[k];
      const tgt = Math.round((len * acc) / total);
      const win = Math.max(6, Math.round(len * 0.15));
      let best = -1, bd = Infinity, m;
      const re = /[.!?…][)"'”’»]*\s+/g;
      while ((m = re.exec(text))) {
        const c = m.index + m[0].length, d = Math.abs(c - tgt);
        if (d <= win && d < bd && c > pos) { best = c; bd = d; }
      }
      if (best < 0) {
        for (let d = 0; d <= len; d++) {
          if (tgt + d < len && text[tgt + d] === ' ' && tgt + d > pos) { best = tgt + d + 1; break; }
          if (tgt - d > pos && text[tgt - d] === ' ') { best = tgt - d + 1; break; }
        }
      }
      const cut = Math.max(pos, Math.min(len, best > 0 ? best : tgt));
      out.push(text.slice(pos, cut).trim());
      pos = cut;
    }
    out.push(text.slice(pos).trim());
    return out;
  }

  // The translation of one paragraph (HTML) -> one text per seg of that paragraph.
  function ocrSegTexts(p, html) {
    const n = p.segs.length;
    const raw = ocrSplitBr(html);
    const joined = raw.join(' ').replace(/\s+/g, ' ').trim();
    if (n === 1) return [joined];
    if (raw.length === n && raw.every(Boolean)) return raw;
    const ne = raw.filter(Boolean);
    if (ne.length === n) return ne;
    return ocrSplitProportional(joined, p.segs.map((s) => s.text.length)); // the translator moved or dropped a <br>
  }

  // Paragraphs are translated as consecutive items of one document (so each sees its neighbours), as HTML:
  // escaped text, with a <br> where the paragraph jumps to another column/page.
  // Result: the service reply plus t.parts[i] (text per seg of paragraph i) and t.full[i] (whole paragraph).
  // OCR leaves debris: stray bars and tildes, spaced-out letters in headings. Taken out before translating
  // (the translator would carry them over, or take them for words).
  function cleanOcr(t) {
    let s = String(t).replace(/[\u00ad\u200b-\u200d\ufeff]/g, ''); // soft hyphens, zero-width characters
    for (let i = 0; i < 2; i++) s = s.replace(/(^|\s)[|¦~_\\^]{1,3}(?=\s|$)/g, '$1'); // a lone | ¦ ~ _ \ ^ between words
    s = s.replace(/^[|¦\]\[]+\s*/, '').replace(/\s*[|¦]+$/, '');                 // bars glued to the start / end of the paragraph
    s = s.replace(/\s+([,.;:!?])(?=\s|$)/g, '$1').replace(/[ \t]{2,}/g, '  ');            // " ," -> ","; double spaces are kept for the next step
    const w = s.trim().split(/ +/);
    if (w.length >= 5 && w.filter((x) => x.length === 1 && /\p{L}/u.test(x)).length >= w.length * 0.7) { // "C A P I T U L O" (a double space is a word break)
      s = s.trim().split(/ {2,}/).map((x) => x.replace(/ /g, '')).join(' ');
    }
    return s.replace(/\s{2,}/g, ' ').trim();
  }

  async function translateParagraphs(paras, sl = settings.source, priority = 'high') {
    const cleaned = paras.map((p) => p.segs.map((s) => cleanOcr(s.text)));
    const texts = cleaned.map((segs) => segs.map(escHtml).join('<br>'));
    // a picture that is already in the target language needs no request at all
    if (sl === 'auto' && settings.source === 'auto' && (await isTargetLang(cleaned.map((s) => s.join(' ')).join(' ')))) {
      const t = { ok: true, translations: texts, detected: settings.target, same: true };
      t.parts = paras.map((p, i) => cleaned[i].slice());
      t.full = t.parts.map((a) => a.join(' ').replace(/\s+/g, ' ').trim());
      return t;
    }
    const t = await bg({ type: 'translate', texts, sl, tl: settings.target, mode: 'html', priority });
    if (!t || !t.ok) throw new Error((t && t.error) || 'Translation failed');
    t.parts = paras.map((p, i) => ocrSegTexts(p, t.translations[i]));
    t.full = t.parts.map((a) => a.join(' ').replace(/\s+/g, ' ').trim());
    return t;
  }

  // OCR -> translate, fixing the OCR language if the first guess was wrong.
  // opts.pick(paragraphs) may narrow down which paragraphs are worth translating (e.g. not the partial ones at a cut edge).
  // Returns { paragraphs (the translated ones), all (everything OCR found), t, lang, note } (note = a hint to show the user),
  // or null if the page moved on meanwhile.
  async function readAndTranslate(image, ep, stage, opts = {}) {
    const say = (s) => { if (stage) stage(s); };
    const priority = opts.priority || 'high';
    const pick = opts.pick || ((ps) => ps);
    const tried = new Set();
    const st = { lang: startingOcrLang(), r: null };
    let loadError = '';
    tried.add(st.lang);
    say('Reading the text…');
    st.r = await ocrCall(image, st.lang);
    if (ep !== epoch) return null;
    if (!st.r || !st.r.ok) throw new Error((st.r && st.r.error) || 'OCR failed');

    // read again with another language; keeps the new result only if it is at least as good
    const retry = async (want) => {
      if (tried.has(want)) return false;
      tried.add(want);
      say('Switching OCR language…');
      const r2 = await ocrCall(image, want);
      if (ep !== epoch) return null;
      if (!r2 || !r2.ok) { loadError = (r2 && r2.error) || 'OCR failed'; return false; } // e.g. language data could not be downloaded
      if (ocrScore(r2) >= ocrScore(st.r)) { st.r = r2; st.lang = want; return true; }
      return false;
    };

    // Once a language has worked on this site we trust it: no second-guessing on later reads (short strips
    // of text would make the detector unreliable anyway).
    const trusted = () => !!ocrGuess && st.lang === ocrGuess;

    // 1. does the text we got look like another language than the one we read it with?
    if (!ocrIsFixed() && !trusted() && st.r.paragraphs.length) {
      const cand = await detectCandidate(st.r.paragraphs.map((p) => p.text).join(' '));
      if (cand && (await retry(withEng(STT.toTess(cand)))) === null) return null;
    }
    if (!st.r.paragraphs.length) return { paragraphs: [], all: [], t: null, lang: st.lang, note: loadError ? 'Could not load the OCR language data: ' + loadError : '' };

    const translate = async () => {
      const sel = pick(st.r.paragraphs) || [];
      if (!sel.length) return { sel, t: null };
      say('Translating…');
      return { sel, t: await translateParagraphs(sel, slFor(st.lang), priority) };
    };
    let cur = await translate();
    if (ep !== epoch) return null;

    // 2. the translator may know better: if it reports another language, read once more with that one
    const det = STT.norm(cur.t && cur.t.detected);
    if (cur.t && !ocrIsFixed() && !trusted() && det && det !== 'en' && STT.toTess(det)) {
      const sw = await retry(withEng(STT.toTess(det)));
      if (sw === null) return null;
      if (sw) {
        cur = await translate();
        if (ep !== epoch) return null;
      }
    }
    if (!ocrIsFixed() && st.lang !== 'eng') setOcrGuess(st.lang); // only a non-English success is remembered; 'eng' would hide the page's own language hint

    const chars = st.r.paragraphs.reduce((s, p) => s + p.text.length, 0) || 1;
    const avg = st.r.paragraphs.reduce((s, p) => s + p.text.length * (p.confidence || 0), 0) / chars;
    let note = '';
    if (loadError) note = 'Could not switch the reading language: ' + loadError;
    else if (avg < 75 && !ocrIsFixed()) note = 'This picture was hard to read. If it is not in English, pick its language under “Image text language” in the popup for a much better result.';
    return { paragraphs: cur.sel, all: st.r.paragraphs, t: cur.t, lang: st.lang, note };
  }

  /* ═════════════ PAGE TEXT ═════════════ */
  /* Text is translated per BLOCK (paragraph, list item, heading, cell, button ...), not per text node.
     A block's text nodes become one fragment  Read <a i="0">the docs</a> before ...  so the translator sees the
     whole sentence; the answer is mapped back onto the same text nodes (only nodeValue is rewritten, no DOM is added). */
  let known = new WeakSet();   // text nodes already registered
  let ours = new WeakMap();    // text node -> value we wrote
  const originals = new Map(); // text node -> original value
  const titled = new Set();    // elements we put a hover title on
  const pendingByParent = new Map();
  const queue = new Map();     // text node -> true if it is on screen right now (translated first)
  let tries = new WeakMap();
  let io = null, mo = null, flushTimer = null, flushing = false; // flushing: kept only because onNavigated resets it
  const observedRoots = new Set();
  let sweepTimer = null, lastSweep = 0, dirty = false, sweepGap = 4000, sweepNo = 0, regCount = 0;
  let ourTitle = null, skipTitle = null, titleBusy = null; // document.title bookkeeping (top frame)

  const UNIT_CHARS = 1500, UNIT_NODES = 60; // largest unit sent as one piece of context
  const REQ_CHARS = 4500, REQ_ITEMS = 80;   // consecutive units sent together in one request
  const MAX_JOBS = 4;                       // parallel requests (visible text may use 2 more)
  const BLOCK_TAGS = new Set(('ADDRESS ARTICLE ASIDE BLOCKQUOTE BODY BUTTON CAPTION DD DETAILS DIALOG DIV DL DT FIELDSET FIGCAPTION FIGURE ' +
    'FOOTER FORM H1 H2 H3 H4 H5 H6 HEADER HGROUP HR HTML LABEL LEGEND LI MAIN MENU NAV OL OPTION P PRE SECTION SUMMARY TABLE TBODY TD TFOOT TH THEAD TR UL').split(' '));
  const FIX_SELECTOR = 'code,kbd,samp,[translate="no"],.notranslate'; // inline bits that stay as they are but give the sentence its context
  let blockCache = new WeakMap(); // element -> is it a block (for elements whose tag does not say)
  let inflight = new WeakMap();   // text node -> value that is being translated right now (reset with every epoch: answers of an older one are dropped)
  const unitCache = new Map();    // fragment -> translation (repeated labels, infinite lists)
  const jobs = [];
  let running = 0, lastFlushAt = 0;

  const worth = (t) => LETTER.test(t) && (t.length >= 2 || CJK.test(t)) && !/^(https?:\/\/|www\.)\S+$/i.test(t);

  /*<pure>*/
  // ── fragment building and result mapping: no DOM access of our own, tested outside the browser ──
  // parts (document order): { t: 'w' writable text | 'f' fixed text (kept, only context) | 's' whitespace | 'b' <br>,
  //                           core (trimmed text), lead, trail (original whitespace around it) }
  const NOSPACE = /^(zh|ja|th|km|lo|my)/i;
  const isWordCh = (c) => !!c && /[\p{L}\p{N}]/u.test(c) && !CJK.test(c);

  function fragmentOf(parts) {
    let id = 0, s = '';
    for (const p of parts) {
      if (p.t === 'b') s += '<br>';
      else if (p.t === 's') s += ' ';
      else {
        p.id = id++;
        s += (p.lead ? ' ' : '') + '<a i="' + p.id + '">' + escHtml(p.core) + '</a>' + (p.trail ? ' ' : '');
      }
    }
    return s.replace(/\s+/g, ' ').trim();
  }

  // The translated fragment as a flat list of { id, text }: text inside <a i="N"> has id N, everything else id null.
  function segmentsOf(root) {
    const segs = [];
    const add = (text, owner) => {
      const last = segs[segs.length - 1];
      if (last && last.owner === owner) last.text += text;
      else segs.push({ owner, id: owner ? +owner.getAttribute('i') : null, text });
    };
    const walk = (node, owner) => {
      for (const c of Array.from(node.childNodes)) {
        if (c.nodeType === 3) add(c.nodeValue, owner);
        else if (c.nodeType === 1) {
          const tag = String(c.tagName).toUpperCase();
          if (tag === 'BR') add(' ', owner);
          else if (tag === 'A' && /^\d+$/.test(c.getAttribute('i') || '')) walk(c, c);
          else walk(c, owner);
        }
      }
    };
    walk(root, null);
    return segs;
  }

  // Maps the translated segments back onto the parts. Returns { bad: true } when the result cannot be trusted
  // (too many ids lost or repeated), else { outs: Map(part -> new node text) } for every writable part.
  function mapUnit(parts, segs) {
    const byId = new Map();
    const writable = [];
    for (const p of parts) if (p.id !== undefined) { byId.set(p.id, p); if (p.t === 'w') writable.push(p); }
    if (!writable.length) return { bad: true };
    const txt = new Map(), seen = new Set(), order = []; // order: writable nodes in the order the translation mentions them
    let pre = '', last = null, dup = 0, tagged = 0;
    for (const s of segs) {
      const p = s.id !== null ? byId.get(s.id) : undefined;
      if (p) {
        tagged++;
        if (seen.has(p)) { // the same id twice: the extra text belongs next to the text before it
          dup++;
          if (last) txt.set(last, txt.get(last) + s.text); else pre += s.text;
          continue;
        }
        seen.add(p);
        if (p.t === 'w') { txt.set(p, pre + s.text); pre = ''; last = p; order.push(p); }
        continue; // fixed text keeps its original; whatever the translator did to it is dropped
      }
      // text outside any tag: attach to the nearest preceding writable node (or the first one that follows)
      if (last) txt.set(last, txt.get(last) + s.text); else pre += s.text;
    }
    let missing = 0;
    for (const p of writable) if (!seen.has(p)) missing++;
    if (writable.length === 1 && !tagged && pre.trim()) { // the translator dropped the tag: the whole answer is this node's text
      txt.set(writable[0], pre); pre = ''; missing = 0; seen.add(writable[0]); order.push(writable[0]);
    }
    if (pre.trim() || (missing + dup) * 3 > writable.length) return { bad: true };
    // The nodes cannot be moved, so if the translator reordered the tags the TEXT is laid out in the translated order:
    // the k-th piece of translation goes into the k-th node (page order) that still has a tag. Reading order beats
    // keeping a link's styling on the exact word; when nothing was reordered this changes nothing.
    const present = writable.filter((p) => seen.has(p));
    const laid = new Map();
    present.forEach((p, k) => laid.set(p, txt.get(order[k])));
    txt.clear();
    for (const [p, v] of laid) txt.set(p, v);
    const outs = new Map();
    let prevNew = '', prevOld = '', any = false;
    for (const p of parts) {
      if (p.t === 'b' || p.t === 's') { prevNew = prevOld = ' '; continue; }
      const raw = p.lead + p.core + p.trail;
      if (p.t === 'f') { prevNew = prevOld = raw.slice(-1); continue; }
      const t = txt.get(p) || '';
      const core = t.trim().replace(/\s+/g, ' ');
      if (!core) { outs.set(p, ''); prevOld = raw.slice(-1); continue; } // its words went elsewhere (or the language does not need them)
      any = true;
      // each node keeps exactly the whitespace it had around it (the separators the translator put between tags are dropped:
      // they would only add stray spaces inside links and the like)
      let lead = p.lead;
      let trail = p.trail;
      // Chinese/Japanese/Thai are written without spaces: the whitespace the source language had around a node is dropped, except between two Latin words
      if (NOSPACE.test(settings.target || '')) { lead = ''; trail = ''; if (isWordCh(prevNew) && isWordCh(core[0])) lead = ' '; const o2 = lead + core; outs.set(p, o2); prevNew = o2.slice(-1); prevOld = raw.slice(-1); continue; }
      // punctuation that now starts this node belongs to the word before it ("término , pero" -> "término, pero"); French keeps its space before : ; ! ?
      if (lead && prevNew && /^[,.;:!?…)\]»”’،؛؟]/.test(core) && !(/^fr/i.test(settings.target) && /^[:;!?»]/.test(core))) lead = '';
      // neighbours that were separate words must not glue together; an original mid-word split (<b>H</b>ello) stays as it was
      if (!lead && isWordCh(prevNew) && isWordCh(core[0]) && !(isWordCh(prevOld) && isWordCh(p.core[0]))) lead = ' ';
      const out = lead + core + trail;
      outs.set(p, out);
      prevNew = out.slice(-1);
      prevOld = raw.slice(-1);
    }
    return any ? { bad: false, outs } : { bad: true };
  }
  /*</pure>*/

  function register(node) {
    if (known.has(node)) return;
    const v = node.nodeValue;
    if (!v || !LETTER.test(v)) return;
    const p = node.parentElement;
    if (!p || p.closest(SKIP_SELECTOR)) return;
    known.add(node);
    regCount++;
    let set = pendingByParent.get(p);
    if (!set) { set = new Set(); pendingByParent.set(p, set); io.observe(p); }
    set.add(node);
  }

  function observeRoot(root) {
    if (observedRoots.has(root)) return;
    observedRoots.add(root);
    mo.observe(root, { childList: true, subtree: true, characterData: true });
  }

  // Walks a subtree and registers its text nodes (and shadow roots), in slices of ~10 ms: a page with tens of thousands of nodes must not freeze for a quarter of a second.
  // It starts synchronously (a small subtree is done before this returns) and carries on from a timer only when it runs long.
  const scanStack = [];
  let scanPumping = false;
  const scanFilter = { acceptNode: (n) => (n.nodeType === 1 && (n.id === HOST_ID || n.matches(SKIP_SELECTOR)) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) };
  function scanBudgeted(root) {
    if (!root) return;
    if (root.nodeType === 3) return register(root);
    if (root.nodeType === 1 && root.closest && root.closest(SKIP_SELECTOR)) return;
    if (root.nodeType !== 1 && root.nodeType !== 11 && root.nodeType !== 9) return;
    scanStack.push({ root, walker: null });
    if (!scanPumping) pumpScan();
  }
  function pumpScan() {
    scanPumping = true;
    const ep = epoch, t0 = performance.now();
    let steps = 0;
    while (scanStack.length) {
      if (!active || !io || ep !== epoch) { scanStack.length = 0; break; }
      const job = scanStack[scanStack.length - 1];
      if (!job.walker) {
        job.walker = document.createTreeWalker(job.root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, scanFilter);
        if (job.root.nodeType === 1 && job.root.shadowRoot) { observeRoot(job.root.shadowRoot); scanStack.push({ root: job.root.shadowRoot, walker: null }); continue; }
      }
      let n, pushed = false;
      while ((n = job.walker.nextNode())) {
        if (n.nodeType === 3) register(n);
        else if (n.shadowRoot) { observeRoot(n.shadowRoot); scanStack.push({ root: n.shadowRoot, walker: null }); pushed = true; break; }
        if ((++steps & 63) === 0 && performance.now() - t0 > 10) { setTimeout(pumpScan, 0); return; }
      }
      if (!pushed) scanStack.splice(scanStack.indexOf(job), 1);
    }
    scanPumping = false;
  }

  function startPageText() {
    if (document.designMode === 'on') return; // a rich-text editor page: the text is the user's own
    io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const set = pendingByParent.get(e.target);
        io.unobserve(e.target);
        pendingByParent.delete(e.target);
        if (!set) continue;
        // on screen right now (translated first) or only inside the 1200px margin (translated after)
        const r = e.boundingClientRect;
        const onScreen = r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth;
        for (const n of set) if (n.isConnected) queue.set(n, onScreen || queue.get(n) === true);
      }
      scheduleFlush();
    }, { rootMargin: '1200px 0px 1200px 0px' });

    mo = new MutationObserver((muts) => {
      let changed = false;
      for (const m of muts) {
        if (m.type === 'childList') {
          m.addedNodes.forEach((nd) => { if (nd.nodeType === 1 || nd.nodeType === 3) scanBudgeted(nd); });
          changed = true;
        } else if (m.type === 'characterData') {
          const n = m.target;
          if (ours.get(n) === n.nodeValue) continue; // our own write
          originals.delete(n);
          known.delete(n);
          register(n);
          changed = true;
        }
      }
      if (changed) { dirty = true; scheduleSweep(); syncTitle(); scheduleImageScan(1500, true); }
    });
    observeRoot(document);
    scanBudgeted(document.body || document.documentElement);
    syncTitle();
  }

  // Page <title>: translated now, and again every time the page changes it (SPAs do this on navigation).
  function syncTitle() {
    if (!IS_TOP || !active || !settings.pageText) return;
    const cur = document.title;
    if (!cur || cur === ourTitle || cur === skipTitle || cur === titleBusy) return;
    titleBusy = cur;
    origTitle = cur;
    const ep = epoch;
    bg({ type: 'translate', texts: [cur], sl: settings.source, tl: settings.target }).then((r) => {
      if (titleBusy === cur) titleBusy = null;
      if (ep !== epoch || !active || !r || !r.ok || document.title !== cur) return;
      const out = r.translations[0];
      if (!out || sameText(out, cur)) { skipTitle = cur; return; }
      skipTitle = null;
      ourTitle = out;
      document.title = out;
    });
  }

  // Safety net: a little after the page settles, walk it again. Catches text that appeared
  // in shadow roots attached after insertion, nodes a framework swapped silently, etc.
  // The walk of a big page is not free, so it backs off: every sweep that finds nothing new doubles the wait (up to a minute),
  // one that finds something starts again at 4 s; and it never takes more than ~2.5% of the time (wait >= 40 x its own duration).
  function scheduleSweep() {
    if (sweepTimer || !active) return;
    const wait = Math.max(1200, sweepGap - (Date.now() - lastSweep));
    sweepTimer = setTimeout(() => {
      sweepTimer = null;
      if (!active || !mo || !dirty || !visible()) return; // a hidden tab sweeps when it comes back
      dirty = false;
      const t0 = performance.now(), r0 = regCount;
      lastSweep = Date.now();
      if (++sweepNo % 10 === 0) prune();
      scanBudgeted(document.body || document.documentElement);
      syncTitle();
      const took = performance.now() - t0;
      sweepGap = regCount > r0 ? 4000 : Math.min(60000, Math.max(sweepGap * 2, 4000));
      sweepGap = Math.min(60000, Math.max(sweepGap, took * 40));
    }, wait);
  }

  // Long single-page sessions: forget nodes the page has thrown away so they can be garbage collected.
  function prune() {
    for (const n of [...originals.keys()]) if (!n.isConnected) originals.delete(n);
    for (const el of [...titled]) if (!el.isConnected) titled.delete(el);
    for (const r of [...observedRoots]) if (r.host && !r.host.isConnected) observedRoots.delete(r);
    blockCache = new WeakMap(); // classes may have changed what is a block
  }

  // First flush ~30 ms after the first visible text shows up; while text keeps arriving (scrolling) batches are spaced out.
  function scheduleFlush() {
    if (flushTimer || !active) return;
    flushTimer = setTimeout(flush, Date.now() - lastFlushAt < 250 ? 120 : 30);
  }

  /* ───── blocks and units ───── */
  // Is this element its own paragraph-like block (so its text is a separate unit)? Tag names decide most cases;
  // anything else asks the computed style once (display:none counts as a block: hidden text is never mixed into visible text).
  const SVG_NS = 'http://www.w3.org/2000/svg';
  function isBlock(el) {
    if (BLOCK_TAGS.has(el.tagName)) return true;
    // SVG: every <text> (a chart label, a diagram caption) is its own unit, and a whole <svg> never merges into the sentence around it;
    // only <tspan>/<textPath> stay inline inside their <text>
    if (el.namespaceURI === SVG_NS) return !(el.localName === 'tspan' || el.localName === 'textPath');
    let v = blockCache.get(el);
    if (v === undefined) {
      v = true;
      try { const d = getComputedStyle(el).display; v = d !== 'inline' && d !== 'contents'; } catch (e) { /* keep true */ }
      blockCache.set(el, v);
    }
    return v;
  }

  function blockOf(n) {
    let el = n.parentElement, top = el;
    while (el && !isBlock(el)) { top = el; el = el.parentElement; }
    return el || top; // text inside a shadow root: the outermost element of that root
  }

  // The block's own text nodes and <br>s in document order. Nested blocks are their own units and are not entered.
  // A huge block (a feed, a log, a table dumped into one <div>) is not rebuilt in full for every flush: the walk keeps only a window of
  // tokens around the nodes that need translating (TOK_WINDOW before the first and after the last) and stops once it is past them.
  const TOK_WINDOW = 40;
  function collectTokens(block, dirtyNodes) {
    const out = [];
    const need = dirtyNodes ? dirtyNodes.size : 0;
    let seen = 0, tail = 0, stop = false;
    const walk = (el, fixed) => {
      for (let c = el.firstChild; c && !stop; c = c.nextSibling) {
        if (c.nodeType === 3) {
          out.push({ n: c, fixed });
          if (need) {
            if (dirtyNodes.has(c)) seen++;
            else if (seen === 0 && out.length > TOK_WINDOW * 2) out.splice(0, out.length - TOK_WINDOW); // far before the first one that matters
            if (seen >= need && ++tail > TOK_WINDOW) stop = true;
          }
        } else if (c.nodeType === 1) {
          if (c.tagName === 'BR') out.push({ br: true });
          else if (c.id === HOST_ID) continue;
          else if (c.matches(SKIP_SELECTOR)) { if (!fixed && c.matches(FIX_SELECTOR) && !isBlock(c)) walk(c, true); }
          else if (!isBlock(c)) walk(c, fixed);
        }
      }
    };
    walk(block, false);
    return out;
  }

  // A block becomes one or more units (large blocks are split at text node boundaries).
  // `dirty` = the nodes that need translating; a unit without any of them is left alone.
  function unitsOf(block, dirtyNodes, high) {
    const units = [];
    let parts = [], len = 0, cnt = 0;
    const close = () => {
      if (cnt && parts.some((p) => p.t === 'w' && dirtyNodes.has(p.n) && worth(p.core))) {
        const u = { block, parts, high, frag: fragmentOf(parts) };
        for (const p of parts) if (p.n) { p.u = u; p.dirty = dirtyNodes.has(p.n); }
        units.push(u);
      }
      parts = []; len = 0; cnt = 0;
    };
    for (const tk of collectTokens(block, dirtyNodes)) {
      if (tk.br) { parts.push({ t: 'b' }); continue; }
      const n = tk.n, cur = n.nodeValue;
      if (!cur) continue;
      // a node we already translated is described by its original, so re-translating a unit starts from the real text
      const raw = ours.get(n) === cur && originals.has(n) ? originals.get(n) : cur;
      const core = raw.trim();
      if (!core) { parts.push({ t: 's' }); continue; }
      if (tk.fixed && core.length > 120) continue;
      if (cnt && (len + core.length > UNIT_CHARS || cnt >= UNIT_NODES)) close();
      parts.push({
        t: tk.fixed || !LETTER.test(core) ? 'f' : 'w', n, cur, raw, core,
        lead: raw.slice(0, raw.length - raw.trimStart().length), trail: raw.slice(raw.trimEnd().length)
      });
      len += core.length; cnt++;
    }
    close();
    return units;
  }

  const docOrder = (a, b) => (a.block === b.block ? a.idx - b.idx : (a.block.compareDocumentPosition(b.block) & 4 ? -1 : 1));

  // groups consecutive items into requests of about `cap` characters
  function packItems(items, cap) {
    const out = [];
    let cur = [], len = 0;
    for (const it of items) {
      if (cur.length && (len + it.frag.length > cap || cur.length >= REQ_ITEMS)) { out.push(cur); cur = []; len = 0; }
      cur.push(it); len += it.frag.length;
    }
    if (cur.length) out.push(cur);
    return out;
  }

  const MAX_BLOCKS = 300; // blocks handled per flush: a huge page is worked off in pieces (visible text first), never in one long task

  function flush() {
    flushTimer = null;
    lastFlushAt = Date.now();
    if (!active || !io) return;
    const ep = epoch;
    // 1. queued text nodes -> their blocks (on-screen text first; what does not fit in this round waits for the next)
    const blocks = new Map();
    for (const pass of [true, false]) {
      for (const [n, high] of queue) {
        if ((high === true) !== pass) continue;
        if (blocks.size >= MAX_BLOCKS) break;
        queue.delete(n);
        if (!n.isConnected) continue;
        const cur = n.nodeValue;
        if (!cur || ours.get(n) === cur || inflight.get(n) === cur) continue;
        const b = blockOf(n);
        let e = blocks.get(b);
        if (!e) blocks.set(b, e = { dirty: new Set(), high: false });
        e.dirty.add(n);
        if (high) e.high = true;
      }
    }
    if (queue.size) scheduleFlush();
    if (!blocks.size) return;
    // 2. blocks -> units, in page order, visible ones first
    const units = [];
    for (const [b, e] of blocks) unitsOf(b, e.dirty, e.high).forEach((u, i) => { u.idx = i; units.push(u); });
    if (!units.length) return;
    units.sort(docOrder);
    // text that is already in the target language is left alone: no request at all
    skipTargetLang(units).then((todo) => { if (ep === epoch && active && todo.length) dispatchUnits(todo, ep); });
  }

  // Which units are not yet in the target language? Long ones are judged on their own, short ones (labels, buttons) follow the verdict on
  // the rest of this batch. Only with source "auto"; the translator's own detection (page language) backs it up.
  async function skipTargetLang(units) {
    if (settings.source !== 'auto') return units;
    const textOf = (u) => u.parts.filter((p) => p.t === 'w').map((p) => p.core).join(' ');
    const texts = units.map(textOf);
    const own = await Promise.all(texts.map((t) => (letterCount(t) >= 40 ? isTargetLang(t) : null)));
    const short = texts.filter((t, i) => own[i] === null).join(' ');
    const pageSaysSo = detected && langBase(detected) === langBase(settings.target);
    const shortIsTarget = short.length > 0 && (pageSaysSo ? letterCount(short) >= 24 && (await isTargetLang(short)) : false);
    return units.filter((u, i) => !(own[i] === true || (own[i] === null && shortIsTarget && !CJK.test(texts[i]))));
  }

  function dispatchUnits(units, ep) {
    const byFrag = new Map(); // identical fragments are sent once
    const items = [];
    const redo = [];          // units whose cached answer did not fit: translated node by node
    for (const high of [true, false]) {
      for (const u of units) {
        if (u.high !== high) continue;
        const cached = unitCache.get(u.frag);
        if (cached !== undefined) { if (!applyUnit(u, cached)) redo.push(u); continue; }
        let it = byFrag.get(u.frag);
        if (!it) { it = { frag: u.frag, units: [], high }; byFrag.set(u.frag, it); items.push(it); }
        it.units.push(u);
        for (const p of u.parts) if (p.t === 'w') inflight.set(p.n, p.cur);
      }
    }
    if (redo.length) translatePlain(redo, ep);
    // 3. requests: visible text split so several run in parallel, the rest in big pieces
    const hi = items.filter((i) => i.high), lo = items.filter((i) => !i.high);
    const hiLen = hi.reduce((s, i) => s + i.frag.length, 0);
    const hiCap = Math.min(REQ_CHARS, Math.max(1500, Math.ceil(hiLen / MAX_JOBS)));
    for (const g of packItems(hi, hiCap)) jobs.push({ ep, high: true, items: g });
    for (const g of packItems(lo, REQ_CHARS)) jobs.push({ ep, high: false, items: g });
    pump();
  }

  // runs queued requests: visible text first, and it may use a couple of extra slots so it never waits behind background work
  function pump() {
    while (jobs.length) {
      let i = jobs.findIndex((j) => j.high);
      if (i < 0) i = 0;
      const job = jobs[i];
      if (job.ep !== epoch || !active) { jobs.splice(i, 1); releaseJob(job); continue; }
      if (running >= (job.high ? MAX_JOBS + 2 : MAX_JOBS)) return;
      jobs.splice(i, 1);
      running++;
      runJob(job).catch(() => {}).then(() => { releaseJob(job); running--; pump(); });
    }
  }

  function releaseJob(job) {
    if (job.ep !== epoch) return; // that epoch's bookkeeping is gone already
    for (const it of job.items) for (const u of it.units) for (const p of u.parts) if (p.t === 'w' && inflight.get(p.n) === p.cur) inflight.delete(p.n);
  }

  const failUnit = (u) => { for (const p of u.parts) if (p.t === 'w' && p.dirty) retry(p.n); };

  async function runJob(job) {
    const ep = job.ep;
    const r = await bg({ type: 'translate', texts: job.items.map((i) => i.frag), sl: settings.source, tl: settings.target, mode: 'html', priority: job.high ? 'high' : 'low' });
    if (ep !== epoch || !active) return; // language/page changed while we waited: drop the stale answer
    if (!r || !r.ok || !Array.isArray(r.translations)) {
      stats.errors++; stats.lastError = (r && r.error) || 'No answer from the translation service';
      for (const it of job.items) it.units.forEach(failUnit);
      return;
    }
    stats.lastError = '';
    if (r.detected && !detected) detected = r.detected;
    const redo = [];
    job.items.forEach((it, i) => {
      const tr = r.translations[i];
      let good = false;
      it.units.forEach((u) => {
        if (applyUnit(u, tr)) good = true; else redo.push(u);
      });
      if (good) { if (unitCache.size > 400) unitCache.clear(); unitCache.set(it.frag, tr); }
    });
    if (redo.length) await translatePlain(redo, ep);
  }

  // Fallback when the context translation of a unit could not be mapped back: translate its text nodes one by one.
  async function translatePlain(units, ep) {
    const byText = new Map();
    for (const u of units) for (const p of u.parts) if (p.t === 'w' && p.dirty && worth(p.core)) {
      let l = byText.get(p.core);
      if (!l) byText.set(p.core, l = []);
      l.push(p);
    }
    const texts = [...byText.keys()];
    const groups = [];
    for (let i = 0; i < texts.length; i += 40) groups.push(texts.slice(i, i + 40));
    const wrote = new Set();
    await pool(groups, 3, async (g) => {
      if (ep !== epoch || !active) return;
      const r = await bg({ type: 'translate', texts: g, sl: settings.source, tl: settings.target });
      if (ep !== epoch || !active) return;
      if (!r || !r.ok) {
        stats.errors++; stats.lastError = (r && r.error) || 'No answer from the translation service';
        for (const t of g) for (const p of byText.get(t)) retry(p.n);
        return;
      }
      stats.lastError = '';
      g.forEach((t, i) => {
        const tr = r.translations[i];
        if (!tr) return;
        for (const p of byText.get(t)) if (writeNode(p, p.lead + tr + p.trail)) wrote.add(p.u);
      });
    });
    for (const u of wrote) { stats.blocks++; setTitle(u); }
  }

  function retry(n) {
    const c = (tries.get(n) || 0) + 1;
    tries.set(n, c);
    if (c > 4) return;
    const ep = epoch;
    setTimeout(() => { if (ep === epoch && active && io && n.isConnected) { known.delete(n); register(n); } }, 4000 * c);
  }

  // Writes one text node (only if the page has not touched it since we read it). Returns true if the node changed.
  function writeNode(p, out) {
    const n = p.n;
    if (!active || !n.isConnected || n.nodeValue !== p.cur) return false;
    if (out.trim() && sameText(out, p.core)) { // the translator left it as it is
      if (p.cur === p.raw) return false;
      out = p.raw; // it was translated before and the new answer says "same as the original": put the original back
    }
    if (out === n.nodeValue) return false;
    if (out === p.raw) originals.delete(n); else originals.set(n, p.raw);
    ours.set(n, out);
    n.nodeValue = out;
    return true;
  }

  // Applies the translated fragment of one unit. Returns false if it could not be mapped (the caller falls back).
  function applyUnit(u, tr) {
    if (!active) return true;
    if (typeof tr !== 'string' || !tr.trim()) return false;
    const m = mapUnit(u.parts, segmentsOf(parseHtml(tr)));
    if (m.bad) return false;
    let wrote = false;
    for (const [p, out] of m.outs) if (writeNode(p, out)) wrote = true;
    if (wrote) { stats.blocks++; setTitle(u); }
    return true;
  }

  // Hover tooltip with the block's original text. A tooltip the page set itself is left alone; ours is refreshed.
  function setTitle(u) {
    const b = u.block;
    if (!settings.hoverOriginal || !b || b === document.body || b === document.documentElement) return;
    if (b.hasAttribute('title') && !b.hasAttribute(TITLE_FLAG)) return;
    let s = '';
    for (const p of u.parts) s += p.t === 'b' || p.t === 's' ? ' ' : p.raw;
    s = s.replace(/\s+/g, ' ').trim();
    if (!s) return;
    b.setAttribute('title', s.length > 500 ? s.slice(0, 497) + '…' : s);
    b.setAttribute(TITLE_FLAG, '1');
    titled.add(b);
  }

  function stopPageText() {
    if (mo) mo.disconnect();
    if (io) io.disconnect();
    mo = io = null;
    observedRoots.clear();
    pendingByParent.clear();
    scanStack.length = 0; scanPumping = false;
    queue.clear();
    jobs.length = 0;
    inflight = new WeakMap(); // requests still on their way belong to the old epoch: their answers are dropped, so a restart must not wait for them
    unitCache.clear();
    blockCache = new WeakMap();
    clearTimeout(flushTimer);
    flushTimer = null;
    clearTimeout(sweepTimer);
    sweepTimer = null; dirty = false;
    for (const [n, orig] of originals) if (n.isConnected && ours.get(n) === n.nodeValue) n.nodeValue = orig;
    originals.clear();
    for (const el of titled) { el.removeAttribute('title'); el.removeAttribute(TITLE_FLAG); }
    titled.clear();
    known = new WeakSet();
    ours = new WeakMap();
    tries = new WeakMap();
    if (IS_TOP) {
      // only restore the title if the page hasn't already replaced our translation with a new one
      if (origTitle !== null && ourTitle !== null && document.title === ourTitle) document.title = origTitle;
      origTitle = ourTitle = skipTitle = titleBusy = null;
    }
  }

  /* ═════════════ OVERLAY INFRASTRUCTURE (image text, snip, cards) ═════════════ */
  let host = null, shadow = null, layer = null;
  const FONT = 'system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans","Noto Sans Devanagari","Noto Sans Gujarati","Noto Sans CJK JP","Noto Sans Arabic",sans-serif';
  const CSS = `
    :host{all:initial}
    *{box-sizing:border-box}
    #layer{position:absolute;left:0;top:0;width:0;height:0}
    .grp{position:absolute;transform-origin:0 0;pointer-events:none}
    .box{position:absolute;display:block;text-align:left;overflow:hidden;border-radius:2px;
      line-height:1.28;font-family:${FONT};font-weight:500;pointer-events:auto;cursor:default;transition:opacity .12s;overflow-wrap:anywhere;hyphens:auto}
        .box.c{text-align:center;text-align-last:center}
    .box.new{animation:bin .22s ease-out}
    .box:hover{opacity:.06}
    .box span{display:block;width:100%}
    /* In-page UI uses the homepage's world: near-black cells, one mint accent, pixel-notched corners. Notched shapes are clipped, so
       borders are drawn by an inset hairline (::after) and focus rings inside the control. System fonts only: nothing is loaded from the page's origin. */
    .card,.player,.pill,.snip .hint{--bg:#060c0b;--cell:#0f1d1a;--cell2:#0b1613;--ink:#e9efe6;--muted:#9fb2aa;--line:rgba(233,239,230,.16);--accent:#4fd1a0;--accent-d:#7be0b9;--accent-ink:#04201a;--accent-soft:rgba(79,209,160,.15);--err:#ff9c88;--err-soft:rgba(255,156,136,.12);--focus:#9ad0f7;--n:4px;
      --notch:polygon(0 var(--n),var(--n) var(--n),var(--n) 0,calc(100% - var(--n)) 0,calc(100% - var(--n)) var(--n),100% var(--n),100% calc(100% - var(--n)),calc(100% - var(--n)) calc(100% - var(--n)),calc(100% - var(--n)) 100%,var(--n) 100%,var(--n) calc(100% - var(--n)),0 calc(100% - var(--n)));
      --mono:ui-monospace,"Cascadia Code","SF Mono",Consolas,"Liberation Mono",monospace;--serif:ui-serif,"Iowan Old Style","Palatino Linotype",Palatino,Georgia,serif;clip-path:var(--notch)}
    .card::after,.player::after{content:"";position:absolute;inset:0;box-shadow:inset 0 0 0 1px var(--line);pointer-events:none}
    .pill{position:absolute;left:0;top:0;transform:translate(-100%,-100%);display:flex;align-items:center;gap:8px;padding:6px 12px 6px 10px;--n:3px;
      background:var(--cell);color:var(--ink);font:500 12px/1 var(--mono);letter-spacing:.02em;box-shadow:inset 0 0 0 1px var(--line);pointer-events:none;white-space:nowrap}
    .pill .spin{margin-right:0}
    @keyframes bin{from{opacity:0}to{opacity:1}}
    .snip{position:fixed;inset:0;background:rgba(6,12,11,.52);cursor:crosshair;pointer-events:auto;z-index:2;touch-action:none}
    .snip .hint{position:fixed;top:16px;left:50%;transform:translateX(-50%);background:var(--cell);color:var(--ink);font:500 12.5px/1.3 var(--mono);
      padding:9px 14px;box-shadow:inset 0 0 0 1px var(--accent);--n:3px}
    .snip .sel{position:fixed;border:2px solid #4fd1a0;background:rgba(79,209,160,.16);box-shadow:0 0 0 1px rgba(6,12,11,.6)}
    /* result card */
    .card{position:fixed;width:380px;max-width:calc(100vw - 20px);background:var(--cell);color:var(--ink);font:14px/1.5 ${FONT};pointer-events:auto;z-index:3;overflow:hidden;--n:6px;
      animation:cin .22s cubic-bezier(.16,1,.3,1)}
    @keyframes cin{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
    .card .hd{display:flex;align-items:center;gap:8px;padding:10px 8px 10px 16px;cursor:grab;user-select:none;touch-action:none}
    .card .hd:active{cursor:grabbing}
    .card .pair{flex:1;min-width:0;display:flex;align-items:center;gap:8px;font:500 11px/1.2 var(--mono);text-transform:uppercase;color:var(--muted);letter-spacing:.08em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .card .pair b{color:var(--ink);font-weight:500}
    .card .pair .ar{color:var(--accent)}
    .card .x{all:unset;cursor:pointer;width:28px;height:28px;display:grid;place-items:center;font-size:18px;line-height:1;color:var(--muted);clip-path:polygon(0 3px,3px 3px,3px 0,calc(100% - 3px) 0,calc(100% - 3px) 3px,100% 3px,100% calc(100% - 3px),calc(100% - 3px) calc(100% - 3px),calc(100% - 3px) 100%,3px 100%,3px calc(100% - 3px),0 calc(100% - 3px))}
    .card .x:hover{background:rgba(233,239,230,.09);color:var(--ink)}
    .card .bd{padding:2px 16px 14px;max-height:min(46vh,320px);overflow:auto;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:rgba(233,239,230,.3) transparent}
    .card .out{white-space:pre-wrap;user-select:text;font:18px/1.55 var(--serif);letter-spacing:-.005em;color:var(--ink)}
    .card .status{display:flex;align-items:center;gap:8px;font:500 12.5px/1.4 var(--mono);color:var(--muted);margin-bottom:10px}
    .card .sk{height:12px;margin:9px 0;background:linear-gradient(90deg,var(--cell2) 0%,rgba(233,239,230,.14) 50%,var(--cell2) 100%);background-size:200% 100%;animation:sh 1.3s ease-in-out infinite}
    @keyframes sh{from{background-position:100% 0}to{background-position:-100% 0}}
    .card .errbox{display:flex;gap:10px;padding:10px 12px;background:var(--err-soft);box-shadow:inset 0 0 0 1px var(--err);color:var(--err);font-size:13.5px}
    .card .errbox i{font-style:normal;font-weight:700}
    .card .note{margin-top:10px;padding:8px 10px;background:var(--cell2);box-shadow:inset 0 0 0 1px var(--line);font-size:12.5px;color:var(--muted)}
    .card .o{margin-top:12px;padding:10px 12px;box-shadow:inset 3px 0 0 var(--accent);background:var(--cell2);white-space:pre-wrap;user-select:text;color:var(--muted);font-size:13.5px}
    .card .ft{display:flex;align-items:center;gap:6px;padding:10px 12px 12px;border-top:1px solid var(--line)}
    .card .ft .sp{flex:1}
    .card .btn,.player .btn{all:unset;cursor:pointer;display:inline-flex;align-items:center;gap:6px;padding:7px 11px;font:600 12.5px/1 ${FONT};color:var(--ink);white-space:nowrap;clip-path:polygon(0 3px,3px 3px,3px 0,calc(100% - 3px) 0,calc(100% - 3px) 3px,100% 3px,100% calc(100% - 3px),calc(100% - 3px) calc(100% - 3px),calc(100% - 3px) 100%,3px 100%,3px calc(100% - 3px),0 calc(100% - 3px));transition:background-color .15s,color .15s}
    .card .btn:hover,.player .btn:hover{background:rgba(233,239,230,.09)}
    .card .btn.on,.player .btn.on{background:var(--accent-soft);color:var(--accent-d)}
    .card .btn.pri{background:var(--accent);color:var(--accent-ink)}
    .card .btn.pri:hover{background:var(--accent-d)}
    .card .btn svg,.player .btn svg{width:15px;height:15px;flex:none}
    .card .btn.ic,.player .btn.ic{padding:7px;min-width:30px;justify-content:center}
    .card .btn[hidden],.player .btn[hidden]{display:none}
    .card .btn:focus-visible,.card .x:focus-visible,.player .btn:focus-visible{box-shadow:inset 0 0 0 2px var(--focus)}
    .card .out .hl{background:rgba(79,209,160,.3);-webkit-box-decoration-break:clone;box-decoration-break:clone}
    .card .vnote{margin-top:10px;padding:8px 10px;background:var(--cell2);box-shadow:inset 0 0 0 1px var(--line);font-size:12.5px;color:var(--muted)}
    .card .vnote.err{background:var(--err-soft);box-shadow:inset 0 0 0 1px var(--err);color:var(--err)}
    .card .vnote[hidden]{display:none}
    /* read-aloud bar */
    .player{position:fixed;left:0;right:0;bottom:18px;margin:0 auto;width:fit-content;max-width:calc(100vw - 20px);display:flex;align-items:center;gap:2px;padding:6px 8px;
      background:var(--cell);color:var(--ink);font:13px/1.4 ${FONT};pointer-events:auto;z-index:4;animation:pin .22s cubic-bezier(.16,1,.3,1)}
    @keyframes pin{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
    .player .btn.play{background:var(--accent);color:var(--accent-ink)}
    .player .btn.play:hover{background:var(--accent-d)}
    .player .sep{width:1px;height:18px;background:var(--line);margin:0 4px;flex:none}
    .player .lbl{flex:1;min-width:0;width:230px;max-width:100%;padding:0 8px;font-size:12.5px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .player .lbl.err{color:var(--err);white-space:normal;width:300px;font-weight:600}
    .player .btn.spd{min-width:44px;justify-content:center;font:500 12px/1 var(--mono)}
    .rd{position:fixed;left:0;top:0;width:0;height:0;opacity:.4;pointer-events:none;z-index:1}
    .rd i{position:fixed;background:#4fd1a0}
    @media (max-width:520px){.player .lbl{width:120px}.player .sep{display:none}}
    @media (prefers-reduced-motion:reduce){.card,.player{animation:none}.card .sk{animation:none}}
    .spin{display:inline-block;flex:none;width:12px;height:12px;border:2px solid rgba(233,239,230,.22);border-top-color:#4fd1a0;border-radius:50%;animation:s .8s linear infinite;vertical-align:-2px;margin-right:8px}
    @keyframes s{to{transform:rotate(360deg)}}
    @media (prefers-reduced-motion:reduce){.spin{animation-duration:2.4s}.box{transition:none}.box.new{animation:none}}
  `;

  function ensureOverlay() {
    if (host && host.isConnected) return;
    host = document.createElement('div');
    host.id = HOST_ID;
    host.style.cssText = 'all:initial;position:absolute;top:0;left:0;width:0;height:0;z-index:2147483647;pointer-events:none;';
    shadow = host.attachShadow({ mode: 'closed' });
    const st = document.createElement('style');
    st.textContent = CSS;
    layer = document.createElement('div');
    layer.id = 'layer';
    shadow.append(st, layer);
    document.documentElement.appendChild(host);
    groups.length = 0;
    pills.clear();
  }

  /* ───────────── screenshots + cropping ───────────── */
  function loadImg(src) {
    return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Could not decode the screenshot')); i.src = src; });
  }

  // A screenshot of a tab the user is not looking at would show a different page entirely,
  // so every capture is refused (hidden = true) unless this tab is the visible one.
  const hiddenError = () => { const e = new Error('This tab is in the background.'); e.hidden = true; return e; };

  // hideRects (optional): viewport rectangles that are about to be read. Only the overlay boxes inside them are hidden for the
  // shot, so labels elsewhere do not blink while new text is read. Without it the whole overlay is hidden.
  async function captureViewport(hideRects) {
    if (!visible()) throw hiddenError();
    const hid = [];
    if (hideRects) {
      if (layer) {
        for (const e of layer.querySelectorAll('.box,.pill')) {
          const b = e.getBoundingClientRect();
          if (hideRects.some((q) => b.right > q.left && b.left < q.left + q.width && b.bottom > q.top && b.top < q.top + q.height)) { e.style.visibility = 'hidden'; hid.push(e); }
        }
      }
    } else if (host) host.style.visibility = 'hidden';
    try {
      if (hid.length || !hideRects) await nextFrames(2); // let the hidden labels repaint; with nothing hidden the shot can be taken at once
      if (!visible()) throw hiddenError();
      const r = await bg({ type: 'capture' });
      if (!r || !r.ok) { const e = new Error((r && r.error) || 'Screen capture failed'); e.hidden = !!(r && r.hidden); throw e; }
      const img = await loadImg(r.dataUrl);
      if (!visible()) throw hiddenError();
      return img;
    } finally {
      for (const e of hid) e.style.visibility = '';
      if (!hideRects && host) host.style.visibility = 'visible';
    }
  }

  // The part of the layout viewport the screenshot shows: all of it, unless the user pinch-zoomed (then the visual viewport:
  // a smaller window that may be shifted; the shot is scaled up to the whole screen).
  function vpBox() {
    const vv = window.visualViewport;
    if (vv && Math.abs(vv.scale - 1) > 0.01) return { x: vv.offsetLeft, y: vv.offsetTop, w: vv.width, h: vv.height };
    return { x: 0, y: 0, w: window.innerWidth, h: window.innerHeight };
  }
  const MAX_CROP_PX = 9e6; // an 8K screen would otherwise cost hundreds of MB of canvases; Tesseract does not need that much, and picks its own scale

  // r is a rectangle in CSS pixels, viewport coordinates. The crop is at the screenshot's own (device pixel) resolution
  // (reduced only when it would exceed MAX_CROP_PX): the OCR side decides if it needs enlarging.
  // kx/ky = crop pixels per CSS px; x0/y0 = where the crop starts (CSS px, layout viewport coordinates).
  function cropShot(shot, r) {
    const vp = vpBox();
    const sx = shot.naturalWidth / vp.w;
    const sy = shot.naturalHeight / vp.h;
    const x0 = Math.max(0, Math.floor((r.left - vp.x) * sx));
    const y0 = Math.max(0, Math.floor((r.top - vp.y) * sy));
    const w = Math.max(1, Math.min(shot.naturalWidth - x0, Math.ceil(r.width * sx)));
    const h = Math.max(1, Math.min(shot.naturalHeight - y0, Math.ceil(r.height * sy)));
    const f = w * h > MAX_CROP_PX ? Math.sqrt(MAX_CROP_PX / (w * h)) : 1;
    const cw = Math.max(1, Math.round(w * f)), ch = Math.max(1, Math.round(h * f));
    const color = document.createElement('canvas');
    color.width = cw; color.height = ch;
    const cx = color.getContext('2d', { willReadFrequently: true });
    if (f < 1) cx.imageSmoothingQuality = 'high';
    cx.drawImage(shot, x0, y0, w, h, 0, 0, cw, ch);
    const gray = document.createElement('canvas');
    gray.width = cw; gray.height = ch;
    const gx = gray.getContext('2d');
    gx.filter = 'grayscale(1) contrast(1.2)';
    gx.drawImage(color, 0, 0);
    return { cx, gray, cw, ch, kx: sx * f, ky: sy * f, x0: x0 / sx + vp.x, y0: y0 / sy + vp.y, px: null };
  }

  const ovClamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const ovMedian = (arr) => { if (!arr.length) return 0; const s = [...arr].sort((p, q) => p - q); return s[s.length >> 1]; };
  const lumOf = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;

  // Paper colour around a box and (when it contrasts enough) the ink colour inside it.
  // All pixels of the crop are read with ONE getImageData; the box (b, in crop pixels) is then sampled from memory.
  function sampleStyle(cr, b, pitchPx) {
    if (!cr.px && !cr.fail) {
      try { cr.px = cr.cx.getImageData(0, 0, cr.cw, cr.ch).data; } catch (e) { cr.fail = true; }
      cr.cx.canvas.width = cr.cx.canvas.height = 0; // the colour copy is not needed any more (the pixels are in memory now)
    }
    if (!cr.px) return { bg: [255, 255, 255], fg: null, lim: null };
    const px = cr.px, W = cr.cw, H = cr.ch;
    const d = Math.max(2, Math.round(Math.min(6, (b.y1 - b.y0) * 0.08)));
    const x0 = ovClamp(Math.round(b.x0 - d), 0, W - 1), x1 = ovClamp(Math.round(b.x1 + d), 0, W - 1);
    const y0 = ovClamp(Math.round(b.y0 - d), 0, H - 1), y1 = ovClamp(Math.round(b.y1 + d), 0, H - 1);
    const R = [], G = [], B = [];
    const take = (x, y) => { const i = (y * W + x) * 4; R.push(px[i]); G.push(px[i + 1]); B.push(px[i + 2]); };
    const stx = Math.max(1, Math.floor((x1 - x0) / 48)), sty = Math.max(1, Math.floor((y1 - y0) / 48));
    for (let x = x0; x <= x1; x += stx) { take(x, y0); take(x, y1); }
    for (let y = y0; y <= y1; y += sty) { take(x0, y); take(x1, y); }
    const bg = [ovMedian(R), ovMedian(G), ovMedian(B)];
    const bl = lumOf(bg[0], bg[1], bg[2]);
    // ink: the pixels inside the box that differ most from the paper
    const ix0 = ovClamp(Math.round(b.x0), 0, W - 1), ix1 = ovClamp(Math.round(b.x1), 0, W - 1);
    const iy0 = ovClamp(Math.round(b.y0), 0, H - 1), iy1 = ovClamp(Math.round(b.y1), 0, H - 1);
    const sx = Math.max(1, Math.floor((ix1 - ix0) / 40)), sy = Math.max(1, Math.floor((iy1 - iy0) / 20));
    const cand = [];
    for (let y = iy0; y <= iy1; y += sy) {
      for (let x = ix0; x <= ix1; x += sx) {
        const i = (y * W + x) * 4;
        cand.push([Math.abs(lumOf(px[i], px[i + 1], px[i + 2]) - bl), i]);
      }
    }
    let fg = null;
    if (cand.length) {
      cand.sort((p, q) => q[0] - p[0]);
      const n = Math.max(3, Math.round(cand.length * 0.05)); // the strongest few: thin strokes are mostly anti-aliased, the mean of more would be washed out
      let r = 0, g = 0, bb = 0, k = 0;
      for (let j = 0; j < n && j < cand.length; j++) { const i = cand[j][1]; r += px[i]; g += px[i + 1]; bb += px[i + 2]; k++; }
      fg = [Math.round(r / k), Math.round(g / k), Math.round(bb / k)];
      if (Math.abs(lumOf(fg[0], fg[1], fg[2]) - bl) < 90) fg = null; // not enough contrast to trust the estimate
    }
    // How far can a label grow (down, right) before it would leave the patch of paper/colour the text sits on?
    // A scan from the text outward over rows/columns that still look like the paper (other text counts as paper; a
    // colour band edge, a rule or a photograph is where at least 85% of the samples differ).
    const NS = 20, grow = (b.y1 - b.y0) * 1.8 + 4 * (pitchPx || 0);
    const bx0 = ovClamp(Math.round(b.x0), 0, W - 1), bx1 = ovClamp(Math.round(b.x1), 0, W - 1);
    const by0 = ovClamp(Math.round(b.y0), 0, H - 1), by1 = ovClamp(Math.round(b.y1), 0, H - 1);
    const xs = [], ys = [];
    for (let k = 0; k < NS; k++) { xs.push(Math.round(bx0 + ((bx1 - bx0) * (k + 0.5)) / NS)); ys.push(Math.round(by0 + ((by1 - by0) * (k + 0.5)) / NS)); }
    const dev = (i) => Math.abs(px[i] - bg[0]) + Math.abs(px[i + 1] - bg[1]) + Math.abs(px[i + 2] - bg[2]) > 90;
    let lb = by1, lr = bx1;
    for (let y = by1 + 1, ymax = Math.min(H - 1, Math.round(by1 + grow)); y <= ymax; y++) {
      let n = 0;
      for (const x of xs) if (dev((y * W + x) * 4)) n++;
      if (n >= NS * 0.85) break;
      lb = y;
    }
    for (let x = bx1 + 1, xmax = Math.min(W - 1, Math.round(bx1 + (b.x1 - b.x0) + 4 * (pitchPx || 0))); x <= xmax; x++) {
      let n = 0;
      for (const y of ys) if (dev((y * W + x) * 4)) n++;
      if (n >= NS * 0.85) break;
      lr = x;
    }
    return { bg, fg, lim: { r: lr + 1, b: lb + 1 } };
  }

  /* ───────────── image overlay groups ───────────── */
  // One group per picture/canvas we put labels on. Besides the labels it keeps what has been read of that element:
  //   covered  vertical ranges (element coordinates, CSS px) that were read completely
  //   tried    ranges that were read without making progress (a paragraph cut by the screen edge), so they are not re-read
  //   units    every text block seen (also untranslated ones: they are obstacles that labels must not grow over)
  const groups = [];
  const groupOf = (el) => groups.find((g) => g.el === el) || null;
  const pills = new Map(); // element -> { div, label }: the small "Translating…" indicator

  // sorted, merged [a, b] ranges
  function ovAddRange(list, a, b) {
    if (b - a < 1) return list;
    const out = [];
    let s = a, e = b;
    for (const [x, y] of list) {
      if (y < s - 1 || x > e + 1) out.push([x, y]);
      else { s = Math.min(s, x); e = Math.max(e, y); }
    }
    out.push([s, e]);
    out.sort((p, q) => p[0] - q[0]);
    return out;
  }
  // the parts of [a, b] that no range covers
  function ovGaps(list, a, b) {
    const out = [];
    let cur = a;
    for (const [x, y] of list) {
      if (y <= cur) continue;
      if (x >= b) break;
      if (x > cur) out.push([cur, Math.min(x, b)]);
      cur = Math.max(cur, y);
      if (cur >= b) break;
    }
    if (cur < b) out.push([cur, b]);
    return out;
  }
  // how far down the contiguous read range that contains y reaches (labels may grow at most that far)
  function ovCoverEnd(g, y) {
    for (const [x, e] of g.covered) if (y >= x - 1 && y <= e + 1) return e >= g.bh - 1 ? g.bh : e;
    return y;
  }
  const ovOverlap = (a, b) => {
    const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
    if (w <= 0 || h <= 0) return 0;
    return (w * h) / Math.max(1, Math.min((a.x1 - a.x0) * (a.y1 - a.y0), (b.x1 - b.x0) * (b.y1 - b.y0)));
  };

  // A canvas has no src: a tiny grayscale copy of its pixels tells us when the page drew something else on it (a page flip).
  // null when the canvas cannot be read (tainted, or a WebGL canvas that is blank outside its own frame).
  let thumbCv = null;
  function canvasThumb(el) {
    try {
      if (!el.width || !el.height) return null;
      const W = 64, H = ovClamp(Math.round((64 * el.height) / el.width), 8, 256);
      if (!thumbCv) thumbCv = document.createElement('canvas');
      thumbCv.width = W; thumbCv.height = H;
      const cx = thumbCv.getContext('2d', { willReadFrequently: true });
      cx.fillStyle = '#fff';
      cx.fillRect(0, 0, W, H);
      cx.drawImage(el, 0, 0, W, H);
      const d = cx.getImageData(0, 0, W, H).data;
      const out = new Uint8Array(W * H);
      for (let i = 0; i < out.length; i++) out[i] = (d[i * 4] * 77 + d[i * 4 + 1] * 150 + d[i * 4 + 2] * 29) >> 8;
      return out;
    } catch (e) { return null; }
  }
  const thumbDiffers = (a, b) => {
    if (!a || !b) return false;
    if (a.length !== b.length) return true;
    let n = 0;
    for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 24) n++;
    return n > a.length * 0.03; // a blinking cursor or a hover highlight stays well below this; a different page does not
  };

  // what the element is currently showing; when this changes the old overlay is wrong
  function srcOf(el) {
    if (el.currentSrc || el.src) return el.currentSrc || el.src;
    if (el.tagName === 'CANVAS') return '';
    try { return getComputedStyle(el).backgroundImage || ''; } catch (e) { return ''; }
  }

  function makeGroup(el, rect) {
    ensureOverlay();
    const div = document.createElement('div');
    div.className = 'grp';
    div.style.width = rect.width + 'px';
    div.style.height = rect.height + 'px';
    layer.appendChild(div);
    const g = {
      el, div, bw: rect.width, bh: rect.height, src: srcOf(el), t0: Date.now(),
      units: [], covered: [], tried: [], pitches: [], inks: [], bodyPx: 0, pitchCss: 0, frozen: false, counted: false,
      thumb: el.tagName === 'CANVAS' ? canvasThumb(el) : null, pending: null, pos: null, shown: true
    };
    groups.push(g);
    return g;
  }

  function removeGroupFor(el) {
    for (let i = groups.length - 1; i >= 0; i--) if (groups[i].el === el) { groups[i].div.remove(); groups.splice(i, 1); }
  }

  function clearImageOverlays() {
    groups.forEach((g) => g.div.remove());
    groups.length = 0;
    clearPills();
  }

  // Is what the labels were made for gone? (another picture, another size, a canvas that was redrawn)
  // deep = also compare canvas pixels; that is a few ms, so it is not done on every scroll frame.
  function groupStale(g, deep) {
    if (!g.el.isConnected) return true;
    if (srcOf(g.el) !== g.src) return true; // carousel / page flip / SPA swapped the picture
    const r = g.el.getBoundingClientRect();
    if (r.width >= 2 && Math.abs(r.width / g.bw - 1) > 0.02) return true; // zoomed or resized: the text was laid out differently
    if (deep && g.thumb && Date.now() - g.t0 > 1200) {
      const t = canvasThumb(g.el);
      if (t) {
        if (!thumbDiffers(g.thumb, t)) g.pending = null;
        else if (g.pending && !thumbDiffers(g.pending, t)) return true; // it changed and has stopped changing (a flip animation is over)
        else g.pending = t;
      }
    }
    return false;
  }

  /* progress pills */
  function placePill(el, p) {
    const r = el.getBoundingClientRect();
    const right = Math.min(r.right, window.innerWidth), bottom = Math.min(r.bottom, window.innerHeight);
    p.div.style.left = Math.max(0, right + window.scrollX - 8) + 'px';
    p.div.style.top = Math.max(0, bottom + window.scrollY - 8) + 'px';
  }
  function showPill(el, text) {
    ensureOverlay();
    let p = pills.get(el);
    if (!p) {
      const div = document.createElement('div');
      div.className = 'pill';
      const sp = document.createElement('span');
      sp.className = 'spin';
      const label = document.createElement('span');
      div.append(sp, label);
      layer.appendChild(div);
      p = { div, label };
      pills.set(el, p);
    }
    p.label.textContent = text;
    placePill(el, p);
  }
  function hidePill(el) { const p = pills.get(el); if (p) { p.div.remove(); pills.delete(el); } }
  function clearPills() { for (const p of pills.values()) p.div.remove(); pills.clear(); }

  // The overlay lives in document coordinates, so it scrolls with the page by itself. This only has to run when the element
  // moved relative to the document (resize, a scrolling container, sticky/animated readers) and writes only what changed.
  let realignQueued = false;
  function realign() {
    realignQueued = false;
    let stale = false;
    for (let i = groups.length - 1; i >= 0; i--) {
      const g = groups[i];
      if (groupStale(g, false)) { g.div.remove(); groups.splice(i, 1); stale = true; continue; }
      const r = g.el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) { if (g.shown) { g.div.style.display = 'none'; g.shown = false; } continue; }
      if (!g.shown) { g.div.style.display = 'block'; g.shown = true; }
      const l = r.left + window.scrollX, t = r.top + window.scrollY, s = r.width / g.bw;
      const p = g.pos;
      if (!p || Math.abs(p.l - l) > 0.05 || Math.abs(p.t - t) > 0.05 || Math.abs(p.s - s) > 0.0005) {
        g.div.style.left = l + 'px';
        g.div.style.top = t + 'px';
        g.div.style.transform = Math.abs(s - 1) > 0.0005 ? `scale(${s})` : '';
        g.pos = { l, t, s };
      }
    }
    for (const [el, p] of pills) placePill(el, p);
    if (stale) scheduleImageScan(250);
  }
  function queueRealign() { if (!realignQueued && (groups.length || pills.size)) { realignQueued = true; requestAnimationFrame(realign); } }

  /* ───────────── layout: one label per text block, no overlaps, one typography for the page ─────────────
     Units are in element coordinates (CSS px): the rectangle the original text occupied, plus what the label needs.
     A label may grow downward into the blank space below its text and to the right up to the column edge, never into a
     neighbour, never beyond what has been read (there may be unread text further down) and never beyond the patch of
     paper/colour it sits on. The body size is shared by the whole picture: the largest size at which (almost) every body
     label fits at normal leading; only the few labels that cannot fit then tighten their leading / shrink on their own. */
  const BODY_K = 0.78;       // first guess of the body size: line spacing * 0.78
  const BOX_PAD = 3, BOX_PADX = 3, IN_PX = 2, IN_PY = 1;
  const LEAD = 1.25;         // leading of the shared body size
  const FIT_LEAD = 1.16;     // a label "fits" the shared size if it fits at this leading (the ladder then gives it 1.25 or, if it must, a little less)
  const FIT_SCALES = [1, 0.96, 0.92, 0.88, 0.84, 0.8, 0.76, 0.72];
  // [font scale, line height] tried in this order for a label that does not fit: a little tighter leading, then a little smaller (both barely visible)
  const LADDER = [[1, LEAD], [1, 1.18], [0.97, 1.18], [0.94, 1.15], [0.91, 1.12], [0.88, 1.1], [0.84, 1.08], [0.8, 1.06], [0.74, 1.05], [0.68, 1.05], [0.62, 1.05]];
  const RTL_LANG = /^(ar|he|iw|fa|ur|yi|ps|sd|ug)/i;

  // seg (bbox in crop pixels) -> unit in element coordinates
  function mkUnit(seg, para, text, cr, full, g) {
    const b = seg.bbox;
    const ox = cr.x0 - full.left, oy = cr.y0 - full.top;
    const x0 = ovClamp(ox + b.x0 / cr.kx, 0, g.bw), x1 = ovClamp(ox + b.x1 / cr.kx, 0, g.bw);
    const y0 = ovClamp(oy + b.y0 / cr.ky, 0, g.bh), y1 = ovClamp(oy + b.y1 / cr.ky, 0, g.bh);
    return { x0, y0, x1, y1, top: y0, cy0: y0, cy1: y1, role: para.role, lines: seg.lines, pitch: para.pitch / cr.ky, text, px: b, ox, oy, kx: cr.kx, ky: cr.ky, ghost: !text, box: null, span: null };
  }

  // size of a label relative to the shared body size: headings keep their ratio to the body text, near-body sizes snap to it
  function relSize(u, pitchCss) {
    const r = pitchCss ? u.pitch / pitchCss : 1;
    if (u.role === 'heading') return ovClamp(r, 0.9, 3.2);
    if (u.role === 'header') return ovClamp(r, 0.6, 1.1);
    return Math.abs(r - 1) < 0.12 ? 1 : ovClamp(r, 0.6, 1.3);
  }

  // ink colour: the median of what was measured for labels on a similar background (one page = one ink)
  function pickInk(g, lum, fg) {
    const near = g.inks.filter((e) => Math.abs(e.lum - lum) < 35);
    if (near.length >= 3 || (!fg && near.length)) {
      const c = [0, 1, 2].map((k) => ovMedian(near.map((e) => e.fg[k])));
      return `rgb(${c[0]},${c[1]},${c[2]})`;
    }
    return fg ? `rgb(${fg[0]},${fg[1]},${fg[2]})` : (lum > 140 ? '#111' : '#fff');
  }

  function layoutUnits(g, fresh, cr) {
    if (!fresh.length) return;
    g.div.style.display = 'block';

    // 1. typography: the body line pitch is the median of every body label of the picture (earlier reads included)
    for (const u of fresh) if (u.role === 'body' && !u.ghost) g.pitches.push(u.pitch);
    if (g.pitches.length > 400) g.pitches.splice(0, g.pitches.length - 400);
    if (!g.frozen && g.pitches.length) g.pitchCss = ovMedian(g.pitches);
    const S0 = Math.round((g.pitchCss || ovMedian(fresh.map((u) => u.pitch)) || 16) * BODY_K * 2) / 2;

    // 2. geometry: neighbours in the same column decide how much room each label has
    const all = g.units.concat(fresh);
    for (const u of fresh) {
      let above = null, below = null;
      const cy = (u.y0 + u.y1) / 2;
      for (const v of all) {
        if (v === u) continue;
        const ov = Math.min(u.x1, v.x1) - Math.max(u.x0, v.x0);
        if (ov < 0.3 * Math.min(u.x1 - u.x0, v.x1 - v.x0)) continue; // not the same column
        if ((v.y0 + v.y1) / 2 > cy) { if (!below || v.y0 < below.y0) below = v; }
        else if (!above || v.y1 > above.y1) above = v;
      }
      u.below = below;
      u.padT = above ? ovClamp((u.y0 - above.y1) / 2 - 0.5, 0, BOX_PAD) : BOX_PAD;
      u.padB = below ? ovClamp((below.y0 - u.y1) / 2 - 0.5, 0, BOX_PAD) : BOX_PAD;
      u.top = Math.max(0, u.y0 - u.padT);
      u.left = Math.max(0, u.x0 - BOX_PADX);
      u.right = Math.min(g.bw, u.x1 + BOX_PADX);
      u.cover = Math.min(g.bh, u.y1 + u.padB);       // the label must at least cover the original text down to here
    }
    // the colour/paper patch each label sits on, and its style (all pixels were read with one getImageData)
    const boxes = fresh.filter((u) => !u.ghost);
    for (const u of boxes) {
      const st = sampleStyle(cr, u.px, u.pitch * u.ky);
      u.bg = st.bg; u.fg = st.fg;
      u.limR = st.lim ? u.ox + st.lim.r / u.kx : Infinity;
      u.limB = st.lim ? u.oy + st.lim.b / u.ky : Infinity;
    }
    for (const u of fresh) {
      // a body label may use the whole width of its column (a short line translated into more words must not wrap into a sliver)
      if (!u.ghost && u.role === 'body') {
        let colR = u.x1, nbR = Infinity;
        for (const v of all) {
          if (v === u) continue;
          const ov = Math.min(u.x1, v.x1) - Math.max(u.x0, v.x0);
          if (v.role === 'body' && ov >= 0.3 * Math.min(u.x1 - u.x0, v.x1 - v.x0)) colR = Math.max(colR, v.x1);
          else if (v.x0 >= u.x1 - 2 && v.y0 < u.cover && v.y1 > u.top) nbR = Math.min(nbR, v.x0 - 4);
        }
        const lim = Math.min(colR + BOX_PADX, nbR, g.bw, u.limR);
        if (lim > u.right) u.right = lim;
      }
      let limit = Math.min(g.bh, ovCoverEnd(g, u.y1));
      if (u.below) limit = Math.min(limit, u.below.top - 1);
      limit = Math.min(limit, u.top + (u.y1 - u.top) * 1.8 + 3 * u.pitch); // a very long translation does not take over the whole blank page
      if (u.limB !== undefined) limit = Math.min(limit, u.limB);
      u.room = Math.max(limit - u.top, u.cover - u.top, u.pitch * 1.1);
    }

    // 3. build the labels (all writes), then fit them in rounds: write every size, then read every height (one layout per round)
    const rtl = RTL_LANG.test(settings.target || '');
    for (const u of boxes) if (u.fg) g.inks.push({ lum: lumOf(u.bg[0], u.bg[1], u.bg[2]), fg: u.fg }); // all measurements first, so every label gets the same ink
    if (g.inks.length > 80) g.inks.splice(0, g.inks.length - 80);
    for (const u of boxes) {
      const lum = lumOf(u.bg[0], u.bg[1], u.bg[2]);
      const box = document.createElement('div');
      box.className = 'box new' + (u.role === 'body' ? '' : ' c');
      box.lang = STT.norm(settings.target) || 'en';
      if (rtl) { box.dir = 'rtl'; if (u.role === 'body') box.style.textAlign = 'right'; }
      box.style.cssText += `;left:${u.left}px;top:${u.top}px;width:${u.right - u.left}px;height:${u.room}px;background:rgb(${u.bg[0]},${u.bg[1]},${u.bg[2]});color:${pickInk(g, lum, u.fg)};padding:${IN_PY}px ${IN_PX}px`;
      const span = document.createElement('span');
      span.textContent = u.text;
      box.appendChild(span);
      box.addEventListener('click', () => { box.remove(); u.box = null; u.ghost = true; }); // click dismisses; the spot stays an obstacle
      g.div.appendChild(box);
      u.box = box; u.span = span; u.fits = false;
      u.rel = relSize(u, g.pitchCss);
    }
    // the shared body size: the largest at which (almost) every ordinary body label fits at normal leading
    const norm = boxes.filter((u) => u.role === 'body' && u.rel === 1);
    if (!g.bodyPx || !g.frozen) {
      let bodyS = S0;
      if (norm.length) {
        const allow = norm.length >= 8 ? Math.floor(norm.length * 0.1) : 0; // a page of a few paragraphs gets one size at which all of them fit
        for (const k of FIT_SCALES) {
          bodyS = Math.max(7, Math.round(S0 * k * 2) / 2);
          for (const u of norm) { u.span.style.fontSize = bodyS + 'px'; u.span.style.lineHeight = String(FIT_LEAD); }
          const hs = norm.map((u) => u.span.offsetHeight);
          if (norm.filter((u, i) => hs[i] > u.room - 2 * IN_PY + 0.5).length <= allow) break;
        }
      }
      g.bodyPx = bodyS;
      if (g.pitches.length >= 8) g.frozen = true; // later reads must match what is already on screen
    }
    for (const u of boxes) u.S = ovClamp(Math.round(g.bodyPx * u.rel * 2) / 2, 7, 96);
    let pending = boxes;
    for (let s = 0; s < LADDER.length && pending.length; s++) {
      for (const u of pending) {
        u.fs = Math.max(7, u.S * LADDER[s][0]);
        u.lh = LADDER[s][1];
        u.span.style.fontSize = u.fs + 'px';
        u.span.style.lineHeight = String(u.lh);
      }
      const hs = pending.map((u) => u.span.offsetHeight);
      const next = [];
      pending.forEach((u, i) => {
        u.th = hs[i];
        if (hs[i] <= u.room - 2 * IN_PY + 0.5) u.fits = true; else next.push(u);
      });
      pending = next;
    }
    // 4. final heights. Text that fits nowhere (rare) is cut at a whole line with an ellipsis instead of mid-line.
    for (const u of boxes) {
      let textH = u.th;
      if (!u.fits) {
        const n = Math.max(1, Math.floor((u.room - 2 * IN_PY) / (u.fs * u.lh)));
        u.span.style.cssText += `;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:${n};overflow:hidden`;
        textH = n * u.fs * u.lh;
      }
      const h = Math.min(u.room, Math.max(textH + 2 * IN_PY + 1, u.cover - u.top));
      u.box.style.height = h + 'px';
      u.cy0 = u.top; u.cy1 = u.top + h;
    }
    g.units.push(...fresh);
    if (g.units.length > 800) g.units.splice(0, g.units.length - 800);
  }

  // Which parts of an element's visible area still need reading? Returns crops { t0, t1 } in element coordinates.
  // Only what is not covered yet, plus about one line of overlap, and never through an existing label (so it does not
  // have to be hidden for the screenshot).
  function planCrops(g, v) {
    const fullH = v.full.height;
    const a = v.top - v.full.top, b = a + v.height;
    const pitch = (g && g.pitchCss) || 24;
    const out = [];
    for (const [u0, u1] of ovGaps(g ? g.covered : [], a, b)) {
      const atTop = u0 <= 0.5, atBot = u1 >= fullH - 0.5;
      const fresh = !g || !g.covered.length;
      if (u1 - u0 < (fresh ? 32 : atTop || atBot ? 16 : Math.max(44, 2.2 * pitch))) continue;
      if (g && g.tried.some((t) => t[0] <= u0 + 2 && t[1] >= u1 - 2)) continue; // already read like this and nothing new could be shown
      const ovl = ovClamp(pitch * 1.5, 18, 48);
      let t0 = u0, t1 = u1;
      if (u0 > a + 0.5) t0 = Math.max(a, u0 - ovl);
      if (u1 < b - 0.5) t1 = Math.min(b, u1 + ovl);
      if (g) {
        for (const u of g.units) {
          if (!u.box) continue;
          if (u.cy1 <= u0 + 1 && u.cy1 > t0) t0 = u.cy1 + 1;
          if (u.cy0 >= u1 - 1 && u.cy0 < t1) t1 = u.cy0 - 1;
        }
      }
      if (t1 - t0 < 16) continue;
      out.push({ t0, t1, topCut: t0 > 0.5 && t0 <= a + 0.5, botCut: t1 < fullH - 0.5 && t1 >= b - 0.5 });
    }
    return out;
  }

  // Decides what a read crop contributes. A text block touching a crop edge that is only the edge of the screen (not of the
  // picture) is cut off: it is not shown, and the covered range stops above it so it gets read once it is fully visible.
  // Returns { sel: paragraphs to translate, ghosts: paragraphs that stay as they are, cs/ce: range now covered }.
  function analyzeCrop(g, all, cr, plan, full) {
    const tEl0 = cr.y0 - full.top, tEl1 = tEl0 + cr.ch / cr.ky;
    const pcs = all.map((p) => p.pitch / cr.ky);
    const pitch = ovMedian(pcs) || g.pitchCss || 24;
    const safety = ovClamp(pitch * 1.1, 12, 40); // a half-cut line can be dropped by the OCR without a trace
    let cs = plan.topCut ? tEl0 + safety : tEl0;
    let ce = plan.botCut ? tEl1 - safety : tEl1;
    const info = all.map((p) => {
      const rects = p.segs.map((s) => ({
        x0: cr.x0 + s.bbox.x0 / cr.kx - full.left, x1: cr.x0 + s.bbox.x1 / cr.kx - full.left,
        y0: cr.y0 + s.bbox.y0 / cr.ky - full.top, y1: cr.y0 + s.bbox.y1 / cr.ky - full.top
      }));
      return { p, rects, ymin: Math.min(...rects.map((r) => r.y0)), ymax: Math.max(...rects.map((r) => r.y1)), pc: p.pitch / cr.ky };
    });
    for (const q of info) {
      if (plan.botCut && q.ymax >= tEl1 - 1.6 * q.pc) { q.partial = true; ce = Math.min(ce, q.ymin - 5); }
      else if (plan.topCut && q.ymin <= tEl0 + 0.8 * q.pc) { q.partial = true; cs = Math.max(cs, q.ymax + 5); }
    }
    const sel = [], ghosts = [];
    for (const q of info) {
      if (q.partial || q.ymax > ce + 0.5 || q.ymin < cs - 0.5) continue; // outside what this read covers: a later read gets it whole
      if (q.rects.some((r) => g.units.some((u) => ovOverlap(r, u) > 0.35))) continue; // already labelled (or deliberately left alone)
      if (!LETTER.test(q.p.text)) { ghosts.push(q.p); continue; } // page numbers and the like: nothing to translate
      sel.push(q.p);
    }
    return { sel, ghosts, cs, ce };
  }

  /* ───────────── finding images worth reading ───────────── */
  const MIN_W = 90, MIN_H = 32;

  function visibleRect(el) {
    const r = el.getBoundingClientRect();
    const vp = vpBox();
    const left = Math.max(vp.x, r.left), top = Math.max(vp.y, r.top);
    const right = Math.min(vp.x + vp.w, r.right), bottom = Math.min(vp.y + vp.h, r.bottom);
    const width = right - left, height = bottom - top;
    if (width < MIN_W || height < MIN_H) return null;
    return { left, top, width, height, full: { left: r.left, top: r.top, width: r.width, height: r.height }, frac: (width * height) / Math.max(1, r.width * r.height) };
  }

  // The average of two measurements of the same element (before and after the screenshot): the shot was taken in between.
  function blendRect(a, b) {
    const dx = (b.full.left - a.full.left) / 2, dy = (b.full.top - a.full.top) / 2;
    return { ...b, left: b.left - dx, top: b.top - dy, full: { ...b.full, left: b.full.left - dx, top: b.full.top - dy } };
  }

  // What needs reading is decided per element by what has been read of it so far (group.covered), not by a signature:
  // a picture is read once; a part that scrolls into view later is read when it arrives; a different picture starts over.
  function collectCandidates(force) {
    const out = [];
    const seen = new Set();
    const consider = (el, kind) => {
      if (seen.has(el)) return;
      seen.add(el);
      if (kind === 'img' && !(el.complete && el.naturalWidth >= 60)) return;
      const v = visibleRect(el);
      if (!v) return;
      if (!force && v.frac < 0.5 && v.width * v.height < 300 * 180) return;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.opacity === '0') return;
      if (!force) {
        if ((failedUntil.get(el) || 0) > Date.now()) return;
        let g = groupOf(el);
        if (g && groupStale(g, true)) { removeGroupFor(el); g = null; }
        if (g && !planCrops(g, v).length) return; // everything visible of it has been read
      }
      out.push({ el, v, kind });
    };
    for (const el of document.images) consider(el, 'img');
    document.querySelectorAll('canvas').forEach((el) => consider(el, 'canvas'));
    if (force) document.querySelectorAll('video').forEach((el) => consider(el, 'video'));
    // elements that show a picture through CSS background-image
    for (let gy = 1; gy <= 5; gy++) {
      for (let gx = 1; gx <= 5; gx++) {
        const stack = document.elementsFromPoint((window.innerWidth * gx) / 6, (window.innerHeight * gy) / 6).slice(0, 5);
        for (const el of stack) {
          if (seen.has(el) || /^(HTML|BODY|IMG|CANVAS|VIDEO)$/.test(el.tagName)) continue;
          const bgi = getComputedStyle(el).backgroundImage;
          if (bgi && bgi !== 'none' && /url\(/.test(bgi)) consider(el, 'bg');
        }
      }
    }
    out.sort((a, b) => b.v.width * b.v.height - a.v.width * a.v.height);
    return out;
  }

  /* ───────────── the OCR → translate → overlay pipeline ───────────── */
  // Reads one range of one element and adds labels for what is new. Everything after an await re-checks that the group
  // is still the live one: a page flip while we were reading makes the answer worthless.
  async function readCrop(c, plan, shot, ep) {
    const { el, v } = c;
    const g = groupOf(el) || makeGroup(el, v.full);
    g.bh = Math.max(g.bh, v.full.height);
    const cr = cropShot(shot, { left: v.left, top: v.full.top + plan.t0, width: v.width, height: plan.t1 - plan.t0 });
    const range = [cr.y0 - v.full.top, cr.y0 - v.full.top + cr.ch / cr.ky];
    stats.busy = 'Reading text in images…';
    const image = await encodeCanvas(cr.gray);
    if (ep !== epoch || !groups.includes(g)) return 0;
    let info = null;
    const res = await readAndTranslate(image, ep, (s) => { stats.busy = s; if (pills.has(el)) showPill(el, s); }, {
      priority: 'high',
      pick: (all) => { info = analyzeCrop(g, all, cr, plan, v.full); return info.sel; }
    });
    if (!res || ep !== epoch || !groups.includes(g)) return 0;
    if (!info) info = analyzeCrop(g, [], cr, plan, v.full);

    if (info.ce - info.cs >= 4) g.covered = ovAddRange(g.covered, info.cs, info.ce);
    g.tried.push(range);
    if (g.tried.length > 16) g.tried.shift();

    const fresh = [];
    if (res.t) {
      res.paragraphs.forEach((p, i) => {
        const parts = res.t.parts[i] || [];
        const full = res.t.full[i];
        const same = res.t.same || !full || sameText(full, cleanOcr(p.text)); // already in the target language: leave the picture alone
        p.segs.forEach((s, k) => fresh.push(mkUnit(s, p, same ? '' : parts[k] || '', cr, v.full, g)));
      });
    }
    for (const p of info.ghosts) for (const s of p.segs) fresh.push(mkUnit(s, p, '', cr, v.full, g));
    layoutUnits(g, fresh, cr);
    const shown = fresh.filter((u) => !u.ghost).length;
    if (shown && !g.counted) { g.counted = true; stats.images++; }
    realign();
    return shown;
  }

  async function processCandidate(c, shot, ep) {
    const el = c.el;
    let plans = planCrops(groupOf(el), c.v);
    if (!plans.length) return 0;
    showPill(el, 'Reading the text…');
    let found = 0;
    try {
      for (let i = 0; i < plans.length && ep === epoch; i++) {
        // an earlier range may have changed what is covered: plan the remaining ones again
        const plan = i === 0 ? plans[0] : planCrops(groupOf(el), c.v)[0];
        if (!plan) break;
        found += await readCrop(c, plan, shot, ep);
      }
    } finally { hidePill(el); }
    return found;
  }

  let scanning = false, rescanAgain = false, scanTimer = null, currentScan = null;
  let failedUntil = new WeakMap(); // element -> time before which a failed read is not retried

  // keep = true: throttle (an already pending scan is left alone) instead of pushing it back every time.
  // A page that mutates every second (a clock, a ticker) would otherwise never get scanned.
  function scheduleImageScan(ms = 600, keep = false) {
    if (!IS_TOP || !active || !settings.imageOcr) return;
    if (keep && scanTimer) return;
    clearTimeout(scanTimer);
    scanTimer = setTimeout(() => { scanTimer = null; scanImages(false); }, ms);
  }

  function scanImages(force, only) {
    if (!IS_TOP || !active && !force) return Promise.resolve(0);
    if (scanning) {
      // a requested read (right-click, Rescan button) must not be lost: run it right after the current one
      if (force) { const again = () => scanImages(force, only); return currentScan.then(again, again); }
      rescanAgain = true;
      return Promise.resolve(0);
    }
    currentScan = runScan(force, only);
    return currentScan;
  }

  async function runScan(force, only) {
    if (!visible()) return 0; // resumes by itself when the tab is shown again (see onVisibility)
    scanning = true;
    lastScanStart = Date.now();
    const ep = epoch;
    const limit = force ? 12 : 6;
    let found = 0, more = false;
    try {
      ensureOverlay();
      await guessReady; // the OCR language remembered for this site
      if (ep !== epoch) return 0;
      prewarmOcr();
      const all = only ? only.map((el) => ({ el, v: visibleRect(el), kind: 'img' })).filter((c) => c.v) : collectCandidates(force);
      const cands = all.slice(0, limit);
      more = all.length > limit;
      if (!cands.length) { if (force) stats.lastScanFound = 0; return 0; }
      if (force) cands.forEach((c) => { failedUntil.delete(c.el); removeGroupFor(c.el); });
      // Capture right away. Only the labels inside the parts about to be read are hidden for the shot.
      const hide = [];
      for (const c of cands) for (const p of planCrops(groupOf(c.el), c.v)) hide.push({ left: c.v.left, top: c.v.full.top + p.t0, width: c.v.width, height: p.t1 - p.t0 });
      const shot = await captureViewport(hide);
      if (ep !== epoch) return 0;
      // Where is everything now? The shot was taken somewhere between the two measurements, so a small drift
      // (slow scrolling) is split down the middle; a larger one means the shot is not usable: try again shortly.
      const live = [];
      for (const c of cands) {
        const v2 = visibleRect(c.el);
        if (!v2) continue;
        const drift = Math.abs(v2.full.top - c.v.full.top) + Math.abs(v2.full.left - c.v.full.left);
        if (drift > 4) { rescanAgain = true; continue; }
        live.push({ ...c, v: drift > 0.5 ? blendRect(c.v, v2) : v2 });
      }
      let netFail = false;
      const run = async (c) => {
        if (ep !== epoch || !visible() || netFail) return;
        try { found += await processCandidate(c, shot, ep); }
        catch (e) {
          stats.errors++; stats.lastError = e.message;
          failedUntil.set(c.el, Date.now() + 30000); // do not hammer a failing image (or the language CDN) on every scroll
          if (/download|connection|network/i.test(e.message)) netFail = true;
        }
      };
      // The first read of a site may have to find out the OCR language; once it knows, the others do not repeat that.
      // After that the pictures are processed side by side: encoding, translating and layout of one overlap the OCR of the next.
      if (live.length > 1 && !ocrIsFixed() && !ocrGuess) { await run(live[0]); await Promise.all(live.slice(1).map(run)); }
      else await Promise.all(live.map(run));
      if (force && ep === epoch) stats.lastScanFound = found;
    } catch (e) {
      if (!e.hidden) { stats.errors++; stats.lastError = e.message; } // a background tab is not an error
    } finally {
      scanning = false; stats.busy = '';
      if (rescanAgain) { rescanAgain = false; scheduleImageScan(250); }
      else if (more && !force && ep === epoch) scheduleImageScan(400); // more pictures than fit in one pass
    }
    return found;
  }

  /* ───────────── what wakes the scanner ───────────── */
  let imageWatcherOn = false, watchTimer = null, imgMo = null, soonTimer = null;
  let scrollTimer = null, scrollLast = 0, scrollY0 = 0, scrollT0 = 0, lastScanStart = 0;

  // A scan soon, but not once per event: many images loading or a busy DOM must not push it back forever.
  function soonScan(ms) {
    if (soonTimer) return;
    soonTimer = setTimeout(() => { soonTimer = null; scheduleImageScan(0); }, ms);
  }

  // Scrolling: the overlay scrolls with the page by itself. New text is read once the scrolling pauses (~250 ms),
  // or about every 700 ms while the page is scrolled slowly (so text appears below as you read). A fast fling waits.
  function onScrollEvent() {
    queueRealign();
    if (!IS_TOP || !active || !settings.imageOcr) return;
    scrollLast = Date.now();
    if (scrollTimer) return;
    scrollY0 = window.scrollY; scrollT0 = scrollLast;
    scrollTimer = setTimeout(scrollTick, 250);
  }
  function scrollTick() {
    scrollTimer = null;
    if (!active) return;
    const now = Date.now();
    if (now - scrollLast >= 240) { scheduleImageScan(0); return; } // scrolling has paused
    const speed = (Math.abs(window.scrollY - scrollY0) / Math.max(1, now - scrollT0)) * 1000;
    if (speed < 450 && now - lastScanStart >= 700) scheduleImageScan(0);
    scrollY0 = window.scrollY; scrollT0 = now;
    scrollTimer = setTimeout(scrollTick, 250);
  }

  const imageBump = () => { queueRealign(); scheduleImageScan(700); };
  const imageLoaded = (e) => { if (e.target && e.target.tagName === 'IMG') soonScan(150); };

  // A page flip replaces the picture (new src, a new element, or a canvas redrawn). Notice it within a fraction of a second
  // instead of waiting for the next scroll or the page-text observer.
  function watchGroups() {
    if (!active || !visible() || !groups.length) return;
    let dropped = false;
    for (let i = groups.length - 1; i >= 0; i--) {
      if (groupStale(groups[i], true)) { groups[i].div.remove(); groups.splice(i, 1); dropped = true; }
    }
    if (dropped) scheduleImageScan(60);
  }
  function onImgMutations(muts) {
    for (const m of muts) {
      if (m.type === 'attributes') { if (m.target.tagName === 'IMG' || m.target.tagName === 'SOURCE') { soonScan(150); return; } continue; }
      for (const n of m.addedNodes) {
        if (n.nodeType === 1 && (n.tagName === 'IMG' || n.tagName === 'CANVAS' || (n.firstElementChild && n.querySelector('img,canvas')))) { soonScan(200); return; }
      }
    }
  }

  function startImageWatcher() {
    if (imageWatcherOn) return;
    window.addEventListener('scroll', onScrollEvent, { capture: true, passive: true });
    window.addEventListener('resize', imageBump, { passive: true });
    document.addEventListener('load', imageLoaded, true);
    watchTimer = setInterval(watchGroups, 400);
    try {
      imgMo = new MutationObserver(onImgMutations);
      imgMo.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'srcset'] });
    } catch (e) { imgMo = null; }
    imageWatcherOn = true;
  }
  function stopImageWatcher() {
    clearTimeout(scanTimer); scanTimer = null;
    clearTimeout(scrollTimer); scrollTimer = null;
    clearTimeout(soonTimer); soonTimer = null;
    if (!imageWatcherOn) return;
    window.removeEventListener('scroll', onScrollEvent, true);
    window.removeEventListener('resize', imageBump);
    document.removeEventListener('load', imageLoaded, true);
    clearInterval(watchTimer); watchTimer = null;
    if (imgMo) { imgMo.disconnect(); imgMo = null; }
    imageWatcherOn = false;
  }

  /* ═════════════ RESULT CARD ═════════════ */
  let card = null, cardMoved = false, cardOff = null, cardVoice = null;
  // Every request that ends in the card (select area, a selection, one image) takes a ticket. Closing the card, or starting something
  // else, makes the ticket stale, so a slow answer cannot bring back a card the user already dismissed.
  let cardJob = 0;
  const cardTicket = () => ++cardJob;
  const cardShow = (job) => (o) => (job === cardJob ? showCard(o) : undefined);
  function closeCard() { cardJob++; dropCard(); }
  function dropCard() {
    if (cardOff) { cardOff(); cardOff = null; }
    if (cardVoice) { cardVoice.end(); cardVoice = null; } // stops its voice and remembers where it was
    if (card) { card.remove(); card = null; }
  }

  const ICONS = {
    play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z"/></svg>',
    pause: '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="5" width="4.2" height="14" rx="1.2"/><rect x="13.8" y="5" width="4.2" height="14" rx="1.2"/></svg>',
    prev: '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="5" y="5" width="2.6" height="14" rx="1"/><path d="M19 6.3v11.4a.8.8 0 0 1-1.25.66L9.5 12.66a.8.8 0 0 1 0-1.32l8.25-5.7A.8.8 0 0 1 19 6.3z"/></svg>',
    next: '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="16.4" y="5" width="2.6" height="14" rx="1"/><path d="M5 6.3v11.4a.8.8 0 0 0 1.25.66l8.25-5.7a.8.8 0 0 0 0-1.32l-8.25-5.7A.8.8 0 0 0 5 6.3z"/></svg>',
    redo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12a8 8 0 1 1 2.6 5.9M4 20v-5h5"/></svg>',
    down: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M6 13l6 6 6-6"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>',
    copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
    speak: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16.5 8.5a5 5 0 0 1 0 7"/></svg>',
    orig: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16M4 12h10M4 18h7"/></svg>'
  };
  function cardBtn(label, icon, cls) {
    const b = document.createElement('button');
    b.className = 'btn' + (cls ? ' ' + cls : '');
    b.innerHTML = ICONS[icon]; // constant markup only, never page or translated text
    b.append(document.createTextNode(label));
    return b;
  }
  const setBtn = (b, label, icon) => { b.innerHTML = ICONS[icon]; b.append(document.createTextNode(label)); };

  // Drag by the header; Esc or a click outside closes. Installed once per card.
  function wireCard(c, hd) {
    let sx = 0, sy = 0, ox = 0, oy = 0, drag = false;
    hd.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      drag = true; sx = e.clientX; sy = e.clientY; ox = c.offsetLeft; oy = c.offsetTop;
      hd.setPointerCapture(e.pointerId);
    });
    hd.addEventListener('pointermove', (e) => {
      if (!drag) return;
      cardMoved = true;
      c.style.left = Math.min(Math.max(0, ox + e.clientX - sx), window.innerWidth - 60) + 'px';
      c.style.top = Math.min(Math.max(0, oy + e.clientY - sy), window.innerHeight - 40) + 'px';
    });
    hd.addEventListener('pointerup', () => { drag = false; });
    const onKey = (e) => { if (e.key === 'Escape' && card) { e.stopPropagation(); closeCard(); } };
    // the shadow root is closed, so from out here only the host is visible in the event path
    const onDown = (e) => { if (card && !e.composedPath().includes(host)) closeCard(); };
    window.addEventListener('keydown', onKey, true);
    setTimeout(() => { if (card === c) window.addEventListener('pointerdown', onDown, true); }, 0);
    cardOff = () => { window.removeEventListener('keydown', onKey, true); window.removeEventListener('pointerdown', onDown, true); };
  }

  function copyText(text) {
    const fallback = () => { const t = document.createElement('textarea'); t.value = text; t.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(t); t.select(); try { document.execCommand('copy'); } catch (e) {} t.remove(); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).catch(fallback); else fallback();
  }

  function showCard({ anchor, loading, error, original, translated, detected: det, hint }) {
    ensureOverlay();
    // Loading stages update the same card in place (no flash, no re-animation, keeps a dragged position).
    const fresh = !card || !card.isConnected;
    if (fresh) {
      dropCard();
      cardMoved = false;
      card = document.createElement('div');
      card.className = 'card';
      card.setAttribute('role', 'dialog');
      card.setAttribute('aria-label', 'Translation');
    } else { if (cardVoice) { cardVoice.end(); cardVoice = null; } card.replaceChildren(); }

    const hd = document.createElement('div'); hd.className = 'hd';
    const pair = document.createElement('div'); pair.className = 'pair';
    const from = document.createElement('span'); from.textContent = det ? STT.name(det) : (loading ? 'Detecting…' : 'Translation');
    const ar = document.createElement('span'); ar.className = 'ar'; ar.textContent = '→';
    const to = document.createElement('b'); to.textContent = STT.name(settings.target);
    pair.append(from, ar, to);
    const x = document.createElement('button'); x.className = 'x'; x.textContent = '×'; x.setAttribute('aria-label', 'Close (Esc)'); x.title = 'Close (Esc)'; x.onclick = closeCard;
    hd.append(pair, x);
    const bd = document.createElement('div'); bd.className = 'bd';
    card.append(hd, bd);

    if (loading) {
      const st = document.createElement('div'); st.className = 'status'; st.setAttribute('aria-live', 'polite');
      const s = document.createElement('span'); s.className = 'spin';
      st.append(s, document.createTextNode(loading));
      bd.appendChild(st);
      for (const w of [92, 100, 64]) { const k = document.createElement('div'); k.className = 'sk'; k.style.width = w + '%'; bd.appendChild(k); }
    } else if (error) {
      const eb = document.createElement('div'); eb.className = 'errbox'; eb.setAttribute('role', 'alert');
      const i = document.createElement('i'); i.textContent = '!';
      const m = document.createElement('span'); m.textContent = error;
      eb.append(i, m);
      bd.appendChild(eb);
    } else {
      const out = document.createElement('div'); out.className = 'out'; out.textContent = translated;
      bd.appendChild(out);
      if (sameText(translated, original)) {
        const n = document.createElement('div'); n.className = 'note';
        n.textContent = `Looks like this is already in ${STT.name(settings.target)} — nothing to change.`;
        bd.appendChild(n);
      }
      if (hint) { const h = document.createElement('div'); h.className = 'note'; h.textContent = hint; bd.appendChild(h); }
      const o = document.createElement('div'); o.className = 'o'; o.textContent = original; o.hidden = true;
      bd.appendChild(o);

      const ft = document.createElement('div'); ft.className = 'ft';
      const ob = cardBtn('Original', 'orig');
      ob.setAttribute('aria-pressed', 'false');
      ob.onclick = () => { o.hidden = !o.hidden; ob.classList.toggle('on', !o.hidden); ob.setAttribute('aria-pressed', String(!o.hidden)); if (!o.hidden) o.scrollIntoView({ block: 'nearest' }); };
      ft.appendChild(ob);
      if (speechOk()) {
        const vn = document.createElement('div'); vn.className = 'vnote'; vn.hidden = true; vn.setAttribute('role', 'status');
        bd.insertBefore(vn, o);
        cardVoice = makeCardVoice(translated, out, vn, ft);
      }
      const sp = document.createElement('span'); sp.className = 'sp';
      const cp = cardBtn('Copy', 'copy', 'pri');
      cp.onclick = () => { copyText(translated); setBtn(cp, 'Copied', 'check'); setTimeout(() => card && setBtn(cp, 'Copy', 'copy'), 1400); };
      ft.append(sp, cp);
      card.appendChild(ft);
    }
    if (fresh) { shadow.appendChild(card); wireCard(card, hd); }
    else {
      // header was rebuilt: re-wire dragging on the new one (old listeners went with the old node)
      if (cardOff) { cardOff(); cardOff = null; }
      wireCard(card, hd);
    }
    if (!fresh && cardMoved) return; // the user put it somewhere: leave it there
    bd.style.maxHeight = '';
    const cw = card.offsetWidth;
    let ch = card.offsetHeight;
    const ih = window.innerHeight, iw = window.innerWidth;
    const a = anchor || { left: iw - cw - 20, top: 20, bottom: 20, width: 0, height: 0 };
    const bottom = a.bottom !== undefined ? a.bottom : a.top + a.height;
    // Never cover what was selected: go below, else above; if neither fits, take the roomier side and let the text scroll.
    const below = ih - bottom - 20, above = a.top - 20;
    let top;
    if (ch <= below) top = bottom + 10;
    else if (ch <= above) top = a.top - ch - 10;
    else if (anchor && Math.max(below, above) >= 140) {
      const room = Math.max(below, above);
      bd.style.maxHeight = Math.max(60, bd.offsetHeight - (ch - room)) + 'px';
      ch = card.offsetHeight;
      top = below >= above ? bottom + 10 : Math.max(10, a.top - ch - 10);
    } else top = Math.max(10, Math.min(bottom + 10, ih - ch - 10)); // tiny window: stay on screen
    card.style.left = Math.min(Math.max(10, a.left), Math.max(10, iw - cw - 10)) + 'px';
    card.style.top = top + 'px';
  }

  /* ═════════════ READ ALOUD ═════════════ */
  /* The voice itself is speech.js (STT.speech): voice choice, sentences, pause/resume, Chrome's speech bugs.
     This section connects it to the page: the card's Listen button, and "Read aloud" for a selection or for the text on the screen,
     with a small player, a highlight on the sentence being read, and a remembered position ("start where it left off"). */
  const speechOk = () => !!(STT.speech && STT.speech.supported());
  const voiceCfg = () => ({ rate: Math.min(2, Math.max(0.5, Number(settings.voiceRate) || 1)), voices: settings.voices || {}, offlineOnly: !!settings.offlineVoices });
  const voiceSig = () => JSON.stringify([voiceCfg(), settings.engine, settings.neuralVoice]);
  let liveReader = null, appliedSig = ''; // the one Reader that speaks now (card or page); starting another ends the old one
  const rateText = () => String(Math.round(voiceCfg().rate * 100) / 100) + '×';
  const fp = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '').slice(0, 28); // a short fingerprint of a text, to find it again
  const snippet = (s, n) => { s = String(s).replace(/\s+/g, ' ').trim(); n = n || 90; return s.length > n ? s.slice(0, n - 1) + '…' : s; };
  const plainBtn = (label, cls) => { const b = document.createElement('button'); b.className = 'btn' + (cls ? ' ' + cls : ''); b.textContent = label; return b; };

  /* ───── the neural voice: Kokoro, run locally on the GPU in the offscreen page (tts-offscreen.mjs). The sound is played here. ───── */
  let audioCtx = null;
  const closeAudio = () => { if (audioCtx) { const c = audioCtx; audioCtx = null; try { c.close(); } catch (e) { /* already closed */ } } };
  function neuralFor() {
    if (settings.engine !== 'neural') return null;
    return {
      supports: (lang) => /^en/i.test(String(lang)), // the voices cover English; other languages use the best browser voice
      context() { if (!audioCtx || audioCtx.state === 'closed') audioCtx = new AudioContext({ sampleRate: 24000 }); return audioCtx; },
      async clip(text, lang, rate) {
        const r = await bg({ type: 'tts-synth', text, voice: settings.neuralVoice || 'af_heart', speed: rate });
        if (!r || !r.ok) throw new Error((r && r.error) || 'The neural voice did not answer.');
        const bin = atob(r.pcm), n = bin.length >> 1, data = new Float32Array(n);
        for (let i = 0; i < n; i++) { let v = bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8); if (v & 0x8000) v -= 0x10000; data[i] = v / 32768; }
        return { data, sr: r.sr || 24000 };
      }
    };
  }

  function newReader() {
    if (liveReader) { liveReader.destroy(); liveReader = null; }
    closeAudio();
    appliedSig = voiceSig();
    const neural = neuralFor();
    if (neural) bg({ type: 'tts-load' }); // start the engine now (a few seconds), while the text is being collected
    liveReader = new STT.speech.Reader({ synth: speechSynthesis, Utterance: SpeechSynthesisUtterance, config: voiceCfg, neural });
    return liveReader;
  }
  // Speed (or voice) changed: a running voice carries on from the same word with the new setting
  function voiceSettingsChanged() {
    if (liveReader && voiceSig() !== appliedSig) { appliedSig = voiceSig(); liveReader.setNeural(neuralFor()); liveReader.refresh(); }
  }
  async function setVoiceRate(rate) {
    settings = { ...settings, voiceRate: rate };
    voiceSettingsChanged();
    try { const { settings: s } = await chrome.storage.local.get('settings'); await chrome.storage.local.set({ settings: { ...STT.DEFAULTS, ...(s || {}), voiceRate: rate } }); } catch (e) { /* extension reloaded: the speed applies until the page is closed */ }
  }

  /* ───── the card's Listen button ───── */
  const cardPos = new Map(); // text -> { item, chunk }: the same text carries on where it stopped (the last few are kept)
  function makeCardVoice(translated, out, vn, ft) {
    const key = fp(translated) + ':' + translated.length;
    const lang = STT.norm(settings.target) || 'en';
    const items = [];
    const re = /\S[\s\S]*?(?=\n[ \t]*\n|$)/g; // paragraphs: separated by a blank line
    for (let m; (m = re.exec(translated)); ) items.push({ text: m[0], base: m.index, lang });
    const src = { count: () => items.length, item: async (i) => items[i] || null };
    let reader = null, noteKind = '';
    const sb = cardBtn('Listen', 'speak');
    const rb = cardBtn('', 'redo', 'ic'); rb.title = 'Start again from the beginning'; rb.setAttribute('aria-label', rb.title); rb.hidden = true;
    const spd = plainBtn(rateText(), 'spd'); spd.title = 'Reading speed'; spd.setAttribute('aria-label', 'Reading speed. Click to change.');
    const say = (msg, kind, isErr) => { noteKind = msg ? kind : ''; vn.textContent = msg || ''; vn.classList.toggle('err', !!isErr); vn.hidden = !msg; };
    const mark = (a, b) => {
      const hl = document.createElement('span'); hl.className = 'hl'; hl.textContent = translated.slice(a, b);
      out.textContent = '';
      out.append(translated.slice(0, a), hl, translated.slice(b));
      const bd = out.parentElement;
      if (!bd) return;
      const r = hl.getBoundingClientRect(), br = bd.getBoundingClientRect();
      if (r.bottom > br.bottom - 8) bd.scrollTop += r.bottom - br.bottom + 28;
      else if (r.top < br.top + 8) bd.scrollTop -= br.top - r.top + 28;
    };
    const unmark = () => { out.textContent = translated; };
    const paint = () => {
      const st = reader ? reader.state : 'idle';
      const on = st === 'playing' || st === 'loading';
      let label = 'Listen', icon = 'speak';
      if (on) { label = 'Pause'; icon = 'pause'; }
      else if (st === 'paused' || (st === 'idle' && cardPos.has(key))) { label = 'Resume'; icon = 'play'; }
      else if (st === 'blocked') { label = 'Play'; icon = 'play'; }
      else if (st === 'ended') label = 'Listen again';
      else if (st === 'error') label = 'Try again';
      setBtn(sb, label, icon);
      sb.classList.toggle('on', on);
      rb.hidden = !(cardPos.has(key) || (reader && st !== 'idle' && st !== 'ended'));
      spd.textContent = rateText();
      if (st === 'blocked') say('Your browser needs a click before it will speak. Press Play.', 'blocked');
      else if (on && (noteKind === 'blocked' || noteKind === 'error' || noteKind === 'fallback')) say('');
    };
    const begin = (pos) => {
      endRead();                       // the page player, if it is open
      say('');
      reader = newReader();
      reader.on('state', paint)
        .on('chunk', (c) => {
          const it = items[c.index];
          mark(it.base + c.s, it.base + c.e);
          cardPos.set(key, { item: c.index, chunk: c.c });
          if (cardPos.size > 12) cardPos.delete(cardPos.keys().next().value);
        })
        .on('end', () => { cardPos.delete(key); unmark(); paint(); })
        .on('note', (kind, info) => {
          if (kind === 'no-voice') say('No ' + STT.name(info.lang) + ' voice is installed on this computer, so this may sound wrong. Add one in your system’s speech settings.', 'novoice');
          else if (kind === 'voice-fallback') say('That voice did not respond, so another one is reading.', 'fallback');
          else if (kind === 'neural-fallback') say('The neural voice is not available right now (' + snippet(info.error, 80) + '), so a browser voice is reading.', 'fallback');
        })
        .on('error', (msg) => say(msg, 'error', true));
      reader.start(src, pos || undefined);
      paint();
    };
    sb.onclick = () => {
      const st = reader ? reader.state : 'idle';
      if (st === 'playing' || st === 'loading') reader.pause();
      else if (reader && (st === 'paused' || st === 'blocked' || st === 'error')) reader.resume();
      else begin(st === 'ended' ? null : cardPos.get(key));
    };
    rb.onclick = () => { cardPos.delete(key); begin(null); };
    spd.onclick = () => { setVoiceRate(STT.speech.nextRate(voiceCfg().rate)); paint(); };
    ft.append(sb, rb, spd);
    paint();
    return {
      end() { // the card closes: the voice stops, and where it was stays in cardPos
        if (reader) { const r = reader; reader = null; if (liveReader === r) { liveReader = null; closeAudio(); } r.destroy(); }
      }
    };
  }

  /* ───── "Read aloud": a selection, or the text on the screen ───── */
  // What is read: text, not controls. Hidden, off-screen, navigation, buttons, code blocks and our own overlay are left out.
  const READ_SKIP = 'script,style,noscript,template,textarea,input,select,option,button,pre,svg,canvas,video,audio,iframe,object,embed,nav,' +
    '[role="navigation"],[role="menu"],[role="menubar"],[role="toolbar"],[role="tablist"],[role="search"],[role="button"],' +
    '[aria-hidden="true"],[hidden],[inert],[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"]';
  const READ_MAX_BLOCKS = 1500, READ_MAX_CHARS = 150000, READ_BLOCK_CHARS = 30000;
  const isWs = (c) => c === 32 || (c >= 9 && c <= 13) || c === 160 || c === 0x3000 || (c >= 0x2000 && c <= 0x200a) || c === 0x202f || c === 0x205f;
  const reduceMotion = () => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; } };

  function readableEl(el) {
    if (el.id === HOST_ID || el.matches(READ_SKIP)) return false;
    if (el.tagName === 'FOOTER' && !el.closest('article,main,section')) return false; // the page's footer, not an article's
    try { if (el.checkVisibility && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false; } catch (e) { /* older engine */ }
    return true;
  }

  // The page's text as a list of blocks (a paragraph, a heading, a list item, a cell...) in reading order: [{ el, key }].
  // With a dialog open, only the dialog is read (the page behind it is not what the user is looking at).
  function collectBlocks() {
    let root = document.body || document.documentElement;
    for (const d of document.querySelectorAll('dialog[open],[aria-modal="true"]')) if (readableEl(d)) { root = d; break; }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.nodeType === 1 ? (readableEl(n) ? NodeFilter.FILTER_SKIP : NodeFilter.FILTER_REJECT) : NodeFilter.FILTER_ACCEPT)
    });
    const out = [];
    let chars = 0, cur = null;
    for (let n; (n = walker.nextNode()); ) {
      const v = n.nodeValue;
      if (!v || !/[\p{L}\p{N}]/u.test(v)) continue;
      const b = blockOf(n);
      if (!b) continue;
      if (!cur || cur.el !== b) {
        if (out.length >= READ_MAX_BLOCKS || chars >= READ_MAX_CHARS) break;
        cur = { el: b, head: '' };
        out.push(cur);
      }
      if (cur.head.length < 80) cur.head += v;
      chars += v.length;
    }
    const wide = Math.max(document.documentElement.scrollWidth, innerWidth);
    // Pictures that were translated by OCR show their text as labels of ours. That is the text the user sees, so that is what is read,
    // and whatever text the page itself has under such a picture (an invisible text layer, the original) is not.
    const live = groups.filter((g) => g.el.isConnected && g.units.some((u) => u.box && u.box.isConnected && !u.ghost)).sort((a, b) => (a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    const covers = live.map((g) => g.el.getBoundingClientRect());
    const dom = out.filter((e) => {
      e.key = fp(e.head);
      if (!e.key) return false;
      const r = e.el.getBoundingClientRect();
      if (!(r.width >= 2 && r.height >= 2 && r.right > -20 && r.left < wide + 20)) return false; // collapsed, or parked off to the side ("screen reader only" text)
      const cx = (r.left + r.right) / 2, cy = (r.top + r.bottom) / 2;
      return !covers.some((c) => cx >= c.left && cx <= c.right && cy >= c.top && cy <= c.bottom);
    });
    if (!live.length) return dom;
    const merged = dom.slice();
    let from = 0;
    for (const g of live) { // each picture's labels go where the picture is in the document
      let at = merged.findIndex((e, i) => i >= from && !!(g.el.compareDocumentPosition(e.el) & Node.DOCUMENT_POSITION_FOLLOWING) && !g.el.contains(e.el));
      if (at < 0) at = merged.length;
      const labels = overlayOrder(g).map((u) => ({ el: u.box, ov: u, key: fp(u.text) }));
      merged.splice(at, 0, ...labels);
      from = at + labels.length;
    }
    return merged;
  }

  // The labels of a translated picture in reading order: full-width items (titles) split the page into bands; inside a band the columns
  // go left to right (a two-page spread: left page, then right page), each top to bottom. Running heads and page numbers are not read.
  function overlayOrder(g) {
    const us = g.units.filter((u) => !u.ghost && u.box && u.box.isConnected && u.role !== 'header' && u.text && /[\p{L}\p{N}]/u.test(u.text)).sort((a, b) => a.y0 - b.y0);
    const out = [];
    let band = [];
    const flush = () => {
      const cols = [];
      for (const u of band.sort((a, b) => a.x0 - b.x0)) {
        const c = cols.find((k) => Math.min(k.x1, u.x1) - Math.max(k.x0, u.x0) >= 0.3 * Math.min(k.x1 - k.x0, u.x1 - u.x0));
        if (c) { c.us.push(u); c.x0 = Math.min(c.x0, u.x0); c.x1 = Math.max(c.x1, u.x1); } else cols.push({ x0: u.x0, x1: u.x1, us: [u] });
      }
      cols.sort((a, b) => a.x0 - b.x0);
      for (const c of cols) out.push(...c.us.sort((a, b) => a.y0 - b.y0));
      band = [];
    };
    for (const u of us) { if (u.x1 - u.x0 > g.bw * 0.6) { flush(); out.push(u); } else band.push(u); }
    flush();
    return out;
  }

  // Translation is still arriving for this block (it was queued or is on its way): reading it now would read the old language
  function translationPending(el) {
    if (!active || !settings.pageText) return false;
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n, k = 0; (n = w.nextNode()) && k < 200; k++) {
      if (!LETTER.test(n.nodeValue) || ours.get(n) === n.nodeValue) continue;
      const p = n.parentElement;
      if (queue.has(n) || inflight.get(n) === n.nodeValue || (p && pendingByParent.has(p) && pendingByParent.get(p).has(n))) return true;
    }
    return false;
  }

  // The text of one block, with whitespace collapsed like the browser shows it, and a map back to the text nodes (for the highlight).
  // runs: [{ node, off, at, len }]: text[at .. at+len) is node.nodeValue[off .. off+len)
  function readBlock(el) {
    let text = '', lastSpace = true, run = null;
    const runs = [];
    const put = (node, off, ch) => {
      if (run && run.node === node && run.off + run.len === off) run.len++;
      else { run = { node, off, at: text.length, len: 1 }; runs.push(run); }
      text += ch;
    };
    const walk = (parent) => {
      for (let c = parent.firstChild; c && text.length < READ_BLOCK_CHARS; c = c.nextSibling) {
        if (c.nodeType === 3) {
          const v = c.nodeValue;
          for (let i = 0; i < v.length; i++) {
            if (isWs(v.charCodeAt(i))) { if (!lastSpace) put(c, i, ' '); lastSpace = true; }
            else { put(c, i, v[i]); lastSpace = false; }
          }
        } else if (c.nodeType === 1) {
          if (c.tagName === 'BR') { text += '\n'; lastSpace = true; run = null; }
          else if (isBlock(c) || !readableEl(c)) continue; // a nested block is an entry of its own
          else walk(c);
        }
      }
    };
    walk(el);
    return { text, runs };
  }

  // Which language is this text in? Voices are per language, and a translated page is still marked with its old language.
  async function readLang(text, el, prev) {
    const n = letterCount(text);
    if (n >= 30) {
      const r = await detectRaw(text);
      const top = r && r.langs[0];
      if (top && (top.p >= 60 || r.reliable)) return top.c;
    }
    if (n < 30 && prev) return prev;                                           // a short heading: same language as what came before
    if (active && settings.pageText) return STT.norm(settings.target) || 'en'; // translated page: the text is in the target language
    const holder = el && el.closest ? el.closest('[lang]') : null;
    return STT.norm((holder && holder.getAttribute('lang')) || document.documentElement.lang) || STT.norm(settings.target) || 'en';
  }

  // The DOM range of text[s, e) of an item read with readBlock (null if the page changed under us)
  function rangeFor(it, s, e) {
    if (!it || !it.runs || !it.runs.length) return null;
    const find = (pos) => {
      let lo = 0, hi = it.runs.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1, r = it.runs[mid];
        if (pos < r.at) hi = mid - 1; else if (pos >= r.at + r.len) lo = mid + 1; else return r;
      }
      return null;
    };
    let a = find(s), z = find(e - 1);
    for (let i = 0; !a && i < 4 && s < e; i++) a = find(++s);
    for (let i = 0; !z && i < 4 && e - 1 > s; i++) z = find(--e - 1);
    if (!a || !z) return null;
    try {
      const rg = document.createRange();
      rg.setStart(a.node, a.off + (s - a.at));
      rg.setEnd(z.node, z.off + (e - 1 - z.at) + 1);
      return rg;
    } catch (e2) { return null; } // the text node changed length (a translation just arrived)
  }
  const firstRect = (range) => { try { for (const r of range.getClientRects()) if (r.width > 1 && r.height > 1) return r; } catch (e) { /* detached */ } return null; };

  const posKeyOf = (k) => 'readpos:' + k;
  async function loadPos(k) { try { const key = posKeyOf(k); const o = await chrome.storage.session.get(key); return (o && o[key]) || null; } catch (e) { return null; } }

  // the first block on the screen (partly visible counts), else the first one below it
  function firstOnScreen(entries) {
    let below = -1;
    for (let i = 0; i < entries.length; i++) {
      const r = entries[i].el.getBoundingClientRect();
      if (r.bottom > 2 && r.top < innerHeight && r.width > 0 && r.height > 0) return i;
      if (below < 0 && r.top >= innerHeight) below = i;
    }
    return Math.max(0, below);
  }
  // find the block we stopped at, even if blocks were added or removed since (same text, nearest to where it was)
  function locate(entries, saved) {
    let best = -1;
    entries.forEach((e, i) => { if (e.key === saved.key && (best < 0 || Math.abs(i - saved.ord) < Math.abs(best - saved.ord))) best = i; });
    return best;
  }

  function pageSource(entries) {
    let prev = null;
    return {
      entries,
      count: () => entries.length,
      item: async (i) => {
        const e = entries[i];
        if (!e || !e.el.isConnected) return null;
        if (e.ov) { // a label on a translated picture: its text is in the target language already
          if (e.ov.ghost || !e.ov.span || !e.ov.span.isConnected) return null;
          const lb = readBlock(e.ov.span);
          return /[\p{L}\p{N}]/u.test(lb.text) ? { text: lb.text, lang: STT.norm(settings.target) || 'en', runs: lb.runs, key: e.key, ord: i, el: e.el } : null;
        }
        // text that is being translated right now: wait for the translation (a moment, no more) instead of reading the old language
        for (let t0 = Date.now(); Date.now() - t0 < 2500 && translationPending(e.el); ) await new Promise((r) => setTimeout(r, 120));
        const b = readBlock(e.el);
        if (!/[\p{L}\p{N}]/u.test(b.text)) return null;
        const lang = (prev = await readLang(b.text, e.el, prev));
        return { text: b.text, lang, runs: b.runs, key: e.key, ord: i, el: e.el };
      },
      // the end of the list: a page that loads more as you scroll (we scrolled along while reading) may have grown
      more: async () => {
        await new Promise((r) => setTimeout(r, 900));
        const fresh = collectBlocks();
        const last = entries[entries.length - 1];
        const at = last ? fresh.findIndex((x) => x.el === last.el) : -1;
        const add = at >= 0 ? fresh.slice(at + 1) : [];
        entries.push(...add);
        return add.length;
      }
    };
  }
  function selectionSource(text) {
    const parts = String(text).slice(0, 200000).split(/\n+/).map((s) => s.trim()).filter(Boolean);
    let prev = null;
    return {
      count: () => parts.length,
      item: async (i) => (parts[i] == null ? null : { text: parts[i], lang: (prev = await readLang(parts[i], null, prev)), runs: null })
    };
  }

  let rd = null, reading = false; // the read-aloud session (reader, player, highlight, listeners) / a start is in progress

  function buildPlayer() {
    ensureOverlay();
    const el = document.createElement('div'); el.className = 'player'; el.setAttribute('role', 'group'); el.setAttribute('aria-label', 'Read aloud');
    const ic = (label, icon, cls) => { const b = document.createElement('button'); b.className = 'btn ic' + (cls ? ' ' + cls : ''); b.innerHTML = ICONS[icon]; b.title = label; b.setAttribute('aria-label', label); return b; };
    const prev = ic('Previous sentence', 'prev'), play = ic('Pause', 'pause', 'play'), next = ic('Next sentence', 'next');
    const lbl = document.createElement('div'); lbl.className = 'lbl';
    const here = plainBtn('From screen'); here.title = 'Start from the top of the screen instead'; here.hidden = true;
    const spd = plainBtn(rateText(), 'spd'); spd.title = 'Reading speed'; spd.setAttribute('aria-label', 'Reading speed. Click to change.');
    const jump = ic('Go to the sentence being read', 'down'); jump.hidden = true;
    const sep = document.createElement('i'); sep.className = 'sep';
    const x = ic('Stop reading (Esc)', 'close');
    el.append(prev, play, next, lbl, here, spd, jump, sep, x);
    const hl = document.createElement('div'); hl.className = 'rd';
    shadow.append(hl, el);
    return { el, hl, prev, play, next, lbl, here, spd, jump, x };
  }

  function paintPlayer() {
    if (!rd) return;
    const ui = rd.ui, st = rd.reader.state;
    if (!ui.el.isConnected) { ensureOverlay(); shadow.append(ui.hl, ui.el); } // the page removed our overlay
    const on = st === 'playing' || st === 'loading' || (st === 'idle' && !rd.now); // before the first sentence the voice is starting, not paused
    ui.play.innerHTML = ICONS[on ? 'pause' : 'play'];
    const pl = on ? 'Pause' : st === 'ended' ? 'Read again' : 'Resume';
    ui.play.title = pl; ui.play.setAttribute('aria-label', pl);
    let text = '', err = false;
    if (st === 'error') { text = rd.lastError || 'The voice stopped.'; err = true; }
    else if (st === 'blocked') text = 'Your browser needs a click before it will speak. Press play.';
    else if (st === 'ended') text = 'Finished';
    else if (st === 'paused' || (st === 'idle' && rd.now)) text = 'Paused';
    else if (st === 'loading' && rd.reader.neural && !rd.reader._neuralOff) text = 'Preparing the neural voice… (a few seconds the first time)';
    else if (rd.hint && Date.now() < rd.hintUntil) text = rd.hint;
    else text = rd.now || 'Getting the voice ready…';
    ui.lbl.textContent = text;
    ui.lbl.title = text;
    ui.lbl.classList.toggle('err', err);
    ui.spd.textContent = rateText();
  }

  // Draws the sentence being read as translucent boxes over the page (nothing in the page itself is touched)
  let paintQueued = false;
  function paintRange() {
    if (paintQueued) return;
    paintQueued = true;
    requestAnimationFrame(() => {
      paintQueued = false;
      if (!rd) return;
      const hl = rd.ui.hl;
      hl.textContent = '';
      if (!rd.range) return;
      let rects;
      try { rects = Array.from(rd.range.getClientRects()); } catch (e) { return; }
      const minH = rects.reduce((m, r) => (r.height > 1 ? Math.min(m, r.height) : m), Infinity);
      for (const r of rects) {
        if (r.width < 2 || r.height < 2 || (rects.length > 1 && r.height > minH * 3)) continue; // skip the box of a wrapping element
        if (r.bottom < -20 || r.top > innerHeight + 20) continue;
        const b = document.createElement('i');
        b.style.cssText = `left:${r.left - 2}px;top:${r.top - 1}px;width:${r.width + 4}px;height:${r.height + 2}px`;
        hl.appendChild(b);
      }
    });
  }

  function scrollParentOf(el) {
    for (let p = el; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
      const o = getComputedStyle(p).overflowY;
      if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight + 4) return p;
    }
    return null; // the page itself
  }
  // keeps the sentence being read in view, unless the user scrolled somewhere else themselves
  function bringIntoView(range) {
    if (!rd || !rd.follow || !range) return;
    const r = firstRect(range);
    if (!r) return;
    const sp = scrollParentOf(range.startContainer.parentElement);
    const top0 = sp ? sp.getBoundingClientRect().top : 0, h = sp ? sp.clientHeight : innerHeight;
    if (r.top >= top0 + Math.min(90, h * 0.12) && r.bottom <= top0 + h - (sp ? 24 : 110)) return; // comfortably visible (the player sits at the bottom)
    (sp || window).scrollBy({ top: r.top - (top0 + h * 0.28), behavior: reduceMotion() ? 'auto' : 'smooth' });
  }

  function writePos(s) {
    if (!s || !s.lastPos) return;
    s.saveAt = Date.now();
    try { chrome.storage.session.set({ [s.posKey]: s.lastPos }).catch(() => {}); } catch (e) { /* extension reloaded */ }
  }

  function endRead() {
    if (!rd) return;
    const s = rd;
    rd = null;
    clearInterval(s.nav);
    for (const [t, fn, o] of s.listeners) window.removeEventListener(t, fn, o);
    writePos(s); // where we were stays for next time (nothing to write once the end was reached)
    if (liveReader === s.reader) { liveReader = null; closeAudio(); }
    s.reader.destroy();
    s.ui.el.remove();
    s.ui.hl.remove();
  }

  async function readAloud(msg) {
    if (reading) return;
    reading = true;
    try {
      await loadSettings();
      if (!speechOk()) return showCard({ anchor: null, error: 'This browser has no speech voices to read with.' });
      if (rd) { rd.reader.toggle(); return; } // the shortcut again: pause / resume
      const sel = String((msg && msg.text) || (window.getSelection && window.getSelection().toString()) || '').trim();
      let src, pos, mode = 'selection', resumed = false;
      const key = pageKey();
      if (sel) src = selectionSource(sel);
      else {
        mode = 'page';
        const entries = collectBlocks();
        if (!entries.length) return showCard({ anchor: null, error: 'There is no text on this screen to read. For text inside a picture, use Select area first.' });
        src = pageSource(entries);
        const saved = await loadPos(key);
        const startIn = async (i, ck, cx) => { // chunk to begin with inside block i: the one we stopped at, else the first one that is on the screen
          const it = await src.item(i);
          if (!it) return { item: i, chunk: 0 };
          const chunks = STT.speech.chunkText(it.text, it.lang);
          let c = ck ? chunks.findIndex((x) => fp(x.text) === ck) : -1;
          if (c < 0 && cx != null) c = Math.min(cx, Math.max(0, chunks.length - 1));
          if (c < 0) { c = 0; for (let k = 0; k < chunks.length; k++) { const rg = rangeFor(it, chunks[k].s, chunks[k].e); const r = rg && firstRect(rg); if (r && r.bottom > 4) { c = k; break; } } }
          return { item: i, chunk: c };
        };
        const at = saved && Date.now() - saved.t < 12 * 3600e3 ? locate(entries, saved) : -1;
        if (at >= 0) { pos = await startIn(at, saved.ck, saved.cx); resumed = true; }
        else pos = await startIn(firstOnScreen(entries));
      }
      closeCard();
      const ui = buildPlayer();
      const reader = newReader();
      rd = { mode, reader, ui, src, key, posKey: posKeyOf(key), follow: true, range: null, now: '', hint: '', hintUntil: 0, lastError: '', lastPos: null, saveAt: 0, listeners: [], nav: 0 };
      const s = rd;

      reader.on('state', paintPlayer)
        .on('chunk', (c) => {
          s.now = snippet(c.text);
          s.range = rangeFor(c.item, c.s, c.e);
          paintRange();
          bringIntoView(s.range);
          paintPlayer();
          if (s.mode === 'page') { s.lastPos = { key: c.item.key, ord: c.item.ord, ck: fp(c.text), cx: c.c, t: Date.now() }; if (Date.now() - s.saveAt > 700) writePos(s); }
        })
        .on('note', (kind, info) => {
          if (kind === 'no-voice') { s.hint = 'No ' + STT.name(info.lang) + ' voice is installed. Add one in your system speech settings.'; s.hintUntil = Date.now() + 9000; }
          else if (kind === 'voice-fallback') { s.hint = 'That voice did not respond. Using another one.'; s.hintUntil = Date.now() + 5000; }
          else if (kind === 'neural-fallback') { s.hint = 'Neural voice unavailable (' + snippet(info.error, 50) + '). Using a browser voice.'; s.hintUntil = Date.now() + 9000; }
          paintPlayer();
        })
        .on('error', (m) => { s.lastError = m; paintPlayer(); })
        .on('end', () => { s.lastPos = null; try { chrome.storage.session.remove(s.posKey).catch(() => {}); } catch (e) { /* gone */ } paintPlayer(); setTimeout(() => { if (rd === s) endRead(); }, 2200); });

      const toggle = () => { if (s.reader.state === 'ended') s.reader.restart(); else s.reader.toggle(); };
      ui.play.onclick = toggle;
      ui.prev.onclick = () => { s.follow = true; ui.jump.hidden = true; s.reader.skip(-1); };
      ui.next.onclick = () => { s.follow = true; ui.jump.hidden = true; s.reader.skip(1); };
      ui.spd.onclick = () => { setVoiceRate(STT.speech.nextRate(voiceCfg().rate)); paintPlayer(); };
      ui.jump.onclick = () => { s.follow = true; ui.jump.hidden = true; bringIntoView(s.range); };
      ui.x.onclick = () => endRead();
      ui.here.onclick = async () => {
        ui.here.hidden = true;
        const i = firstOnScreen(s.src.entries);
        s.follow = true; ui.jump.hidden = true;
        const it = await s.src.item(i);
        let c = 0;
        if (it) { const chunks = STT.speech.chunkText(it.text, it.lang); for (let k = 0; k < chunks.length; k++) { const rg = rangeFor(it, chunks[k].s, chunks[k].e); const r = rg && firstRect(rg); if (r && r.bottom > 4) { c = k; break; } } }
        if (rd === s) s.reader.start(s.src, { item: i, chunk: c });
      };
      if (resumed) { ui.here.hidden = false; setTimeout(() => { ui.here.hidden = true; }, 12000); s.hint = 'Continuing where you left off'; s.hintUntil = Date.now() + 5000; }

      // the user scrolls: stop dragging the page back to the sentence (the jump button brings them there)
      const userScroll = (e) => {
        if (!rd || !rd.follow || (e.composedPath && e.composedPath().includes(host))) return;
        if (e.type === 'keydown') {
          const t = e.target;
          if (!/^(ArrowUp|ArrowDown|PageUp|PageDown|Home|End| )$/.test(e.key) || (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)))) return; // typing is not scrolling
        }
        if (e.type === 'pointerdown' && e.clientX < document.documentElement.clientWidth) return; // only a press on the scrollbar
        rd.follow = false; ui.jump.hidden = false;
      };
      const onKey = (e) => { if (e.key === 'Escape' && rd === s) endRead(); };
      const onHide = () => { writePos(s); try { s.reader.stop(); } catch (e) { /* ignore */ } };
      const L = (t, fn, o) => { window.addEventListener(t, fn, o); s.listeners.push([t, fn, o]); };
      L('wheel', userScroll, { capture: true, passive: true });
      L('touchmove', userScroll, { capture: true, passive: true });
      L('keydown', userScroll, true);
      L('pointerdown', userScroll, true);
      L('keydown', onKey, true);
      L('scroll', paintRange, { capture: true, passive: true });
      L('resize', paintRange, { passive: true });
      L('pagehide', onHide);
      s.nav = setInterval(() => { if (pageKey() !== s.key) endRead(); }, 600); // a single-page app moved on: the old page's text is gone

      paintPlayer();
      reader.start(src, pos);
    } catch (e) {
      endRead();
      showCard({ anchor: null, error: 'Could not start reading: ' + ((e && e.message) || e) });
    } finally { reading = false; }
  }

  /* ═════════════ AREA SELECT ═════════════ */
  function pickArea() {
    return new Promise((resolve) => {
      ensureOverlay();
      closeCard();
      const el = document.createElement('div');
      el.className = 'snip';
      const hint = document.createElement('div'); hint.className = 'hint'; hint.textContent = 'Drag over the text you want translated. Esc cancels.';
      const sel = document.createElement('div'); sel.className = 'sel'; sel.hidden = true;
      el.append(hint, sel);
      let x0 = 0, y0 = 0, drag = false;
      const rectOf = (e) => ({ left: Math.min(x0, e.clientX), top: Math.min(y0, e.clientY), width: Math.abs(e.clientX - x0), height: Math.abs(e.clientY - y0) });
      const paint = (e) => { const r = rectOf(e); Object.assign(sel.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' }); };
      const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); finish(null); } };
      const finish = (r) => { window.removeEventListener('keydown', onKey, true); el.remove(); resolve(r); };
      el.addEventListener('pointerdown', (e) => { drag = true; x0 = e.clientX; y0 = e.clientY; sel.hidden = false; paint(e); el.setPointerCapture(e.pointerId); e.preventDefault(); });
      el.addEventListener('pointermove', (e) => { if (drag) paint(e); });
      el.addEventListener('pointerup', (e) => {
        if (!drag) return;
        drag = false;
        const r = rectOf(e);
        finish(r.width < 12 || r.height < 12 ? null : { ...r, bottom: r.top + r.height });
      });
      window.addEventListener('keydown', onKey, true);
      shadow.appendChild(el);
    });
  }

  async function startSnip() {
    const rect = await pickArea();
    if (!rect) return;
    const job = cardTicket(), show = cardShow(job);
    try {
      const shot = await captureViewport();
      show({ anchor: rect, loading: 'Reading the text…' });
      await loadOcrGuess();
      const image = await encodeCanvas(cropShot(shot, rect).gray);
      const res = await readAndTranslate(image, epoch, (s) => show({ anchor: rect, loading: s }));
      if (job !== cardJob) return; // the card was closed while the text was being read
      if (!res) return closeCard(); // translation was stopped/restarted meanwhile: don't leave a spinner up
      if (!res.paragraphs.length || !res.t) {
        return show({ anchor: rect, error: 'No readable text in that area. Try a tighter selection, or choose the text language under "Image text language" in the popup.' });
      }
      // paragraphs are separate items of one translation (each sees its neighbours), shown with a blank line between them
      show({ anchor: rect, original: res.paragraphs.map((p) => p.text).join('\n\n'), translated: res.t.full.join('\n\n'), detected: res.t.detected, hint: res.note });
    } catch (e) {
      show({ anchor: rect, error: e.message });
    }
  }

  async function showSelection(text) {
    if (!text) return;
    closeCard(); // a new request starts a new card at the new spot
    const job = cardTicket(), show = cardShow(job);
    let anchor = null;
    const s = window.getSelection();
    if (s && s.rangeCount) { const r = s.getRangeAt(0).getBoundingClientRect(); if (r.width || r.height) anchor = { left: r.left, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; }
    // blank-line separated paragraphs are consecutive items (translated together, so each has its context); line breaks survive as <br>
    const paras = String(text).split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean);
    if (!paras.length) return;
    show({ anchor, loading: 'Translating…' });
    const t = await bg({ type: 'translate', texts: paras.map((p) => escHtml(p).replace(/\r?\n/g, '<br>')), sl: settings.source, tl: settings.target, mode: 'html', priority: 'high' });
    if (job !== cardJob) return; // closed while waiting
    if (!t || !t.ok) return show({ anchor, error: (t && t.error) || 'Translation failed. Check your connection and try again.' });
    const out = paras.map((_, i) => ocrSplitBr((t.translations || [])[i] || paras[i]).join('\n')).join('\n\n');
    show({ anchor, original: text, translated: out, detected: t.detected });
  }

  async function translateImageBySrc(src) {
    closeCard();
    const job = cardTicket(), show = cardShow(job);
    const el = [...document.images].find((i) => i.currentSrc === src || i.src === src);
    if (el) {
      const r = el.getBoundingClientRect();
      if (r.top < 0 || r.bottom > window.innerHeight || r.left < 0 || r.right > window.innerWidth) { el.scrollIntoView({ block: 'center', inline: 'nearest' }); await sleep(500); }
      const found = await scanImages(true, [el]);
      if (!found) {
        const rr = el.getBoundingClientRect();
        showCard({ anchor: { left: rr.left, top: rr.top, bottom: rr.bottom, width: rr.width, height: rr.height }, error: stats.lastError || 'No readable text found in this image.' });
      }
      return;
    }
    // image lives in another frame or is not an <img>: read it straight from its URL
    show({ anchor: null, loading: 'Reading the image…' });
    const d = await bg({ type: 'fetch-image', url: src });
    if (job !== cardJob) return;
    if (!d || !d.ok) return show({ error: (d && d.error) || 'Could not load the image.' });
    try {
      await loadOcrGuess();
      const res = await readAndTranslate(d.dataUrl, epoch, (s) => show({ loading: s }));
      if (job !== cardJob) return;
      if (!res) return closeCard();
      if (!res.paragraphs.length || !res.t) return show({ error: 'No readable text found in this image.' });
      show({ original: res.paragraphs.map((p) => p.text).join('\n\n'), translated: res.t.full.join('\n\n'), detected: res.t.detected, hint: res.note });
    } catch (e) { show({ error: e.message }); }
  }

  /* ═════════════ START / STOP ═════════════ */
  // autoStarted: translation began because the site is on the "always translate" list, not because the
  // user turned it on for this tab. Such a start must not follow the tab to other sites.
  let autoStarted = false;
  function report() { if (IS_TOP) bg({ type: 'state', active, auto: autoStarted }); }
  let cmdSeq = 0, cmdChain = Promise.resolve();
  const enqueue = (fn) => { cmdChain = cmdChain.then(fn).catch(() => {}); return cmdChain; };

  /* ───────────── navigation + tab visibility ───────────── */
  // Single-page apps change the address without loading a new document, so nothing "restarts".
  // We notice the address change and rebuild what we know about the page.
  // A change of #fragment alone (scroll-spy, in-page anchors) is not a new page.
  const pageKey = () => location.origin + location.pathname + location.search;
  let navOn = false, navTimer = null, lastHref = pageKey();

  function onNavigated() {
    if (!active) return;
    epoch++;                    // answers still in flight belong to the previous page
    detected = null;            // the new page may be in another language
    // ocrGuess is kept on purpose: the OCR language of a site does not change with the page, and re-learning it is expensive
    failedUntil = new WeakMap();
    tries = new WeakMap();
    // Labels stay for pictures that are still the same (their src/size/pixels are watched separately), so a reader that
    // updates the address while you scroll does not flash everything. A canvas we cannot read pixels from cannot be
    // checked, so its labels are dropped here.
    for (let i = groups.length - 1; i >= 0; i--) {
      if (groupStale(groups[i], true) || (groups[i].el.tagName === 'CANVAS' && !groups[i].thumb)) { groups[i].div.remove(); groups.splice(i, 1); }
    }
    flushing = false;
    inflight = new WeakMap();   // answers still on their way are dropped (epoch changed): the nodes must be asked for again
    jobs.length = 0;
    prune();
    if (io) {
      for (const p of [...pendingByParent.keys()]) if (!p.isConnected) { io.unobserve(p); pendingByParent.delete(p); }
      known = new WeakSet();    // look at every node again; already-translated ones are skipped cheaply
      scanBudgeted(document.body || document.documentElement);
    }
    sweepGap = 4000;
    // keep ourTitle/origTitle: if the page did not change its title, the translated one is still ours
    skipTitle = titleBusy = null;
    syncTitle();
    scheduleImageScan(500);
  }

  function checkHref() {
    if (!active || orphaned) return;
    const k = pageKey();
    if (k === lastHref) return;
    lastHref = k;
    onNavigated();
  }

  function onVisibility() {
    if (!active) return;
    if (visible()) { queueRealign(); scheduleImageScan(300); scheduleSweep(); checkHref(); }
    else clearTimeout(scanTimer);
  }

  // coming back from the back/forward cache: the page is the same object but may have been frozen for a long time
  function onPageShow(e) { if (e.persisted && active) { lastHref = pageKey(); onNavigated(); } }

  function startNavWatcher() {
    lastHref = pageKey();
    if (navOn) return;
    navOn = true;
    window.addEventListener('popstate', checkHref);
    window.addEventListener('hashchange', checkHref);
    window.addEventListener('pageshow', onPageShow);
    document.addEventListener('visibilitychange', onVisibility);
    try { if (window.navigation) window.navigation.addEventListener('navigatesuccess', checkHref); } catch (e) { /* older Chrome */ }
    navTimer = setInterval(checkHref, 700); // pushState fires no event in every browser; this is the backstop
  }

  function stopNavWatcher() {
    if (!navOn) return;
    navOn = false;
    clearInterval(navTimer);
    window.removeEventListener('popstate', checkHref);
    window.removeEventListener('hashchange', checkHref);
    window.removeEventListener('pageshow', onPageShow);
    document.removeEventListener('visibilitychange', onVisibility);
    try { if (window.navigation) window.navigation.removeEventListener('navigatesuccess', checkHref); } catch (e) { /* ignore */ }
  }

  function start() {
    if (active || orphaned) return;
    active = true;
    epoch++;
    Object.assign(stats, { blocks: 0, images: 0, errors: 0, lastError: '', busy: '', lastScanFound: null });
    startNavWatcher();
    if (settings.pageText) startPageText();
    if (IS_TOP && settings.imageOcr) {
      loadOcrGuess().then(() => { if (active && mayHaveImageText()) prewarmOcr(); }); // OCR workers start loading now, while the first screenshot is taken
      startImageWatcher();
      scheduleImageScan(settings.pageText ? 150 : 50);
    }
    report();
  }

  // Tears everything down and puts the page back. Does not tell the background script.
  function teardown() {
    active = false;
    epoch++;
    stopPageText();
    stopImageWatcher();
    stopNavWatcher();
    clearImageOverlays();
    detected = null;
    ocrGuess = null;       // the site's remembered language lives on in chrome.storage.session and is reloaded on the next start
    lastPrewarm = null;
    guessReady = Promise.resolve();
  }

  function stop() {
    if (!active) return;
    teardown();
    report();
  }

  // Settings changed while translating: rebuild quietly, without flashing "off" to the toolbar.
  function restart() {
    if (!active) return;
    teardown();
    start();
  }

  function onSettingsChanged(old) {
    if (!active) return;
    const keys = ['target', 'source', 'pageText', 'apiKey', 'hoverOriginal'];
    if (keys.some((k) => old[k] !== settings[k])) { restart(); return; }
    if (!IS_TOP) return;
    if (old.imageOcr !== settings.imageOcr) {
      if (settings.imageOcr) { loadOcrGuess().then(() => { if (active && mayHaveImageText()) prewarmOcr(); }); startImageWatcher(); scheduleImageScan(300); } else { stopImageWatcher(); clearImageOverlays(); }
    } else if (old.ocrLang !== settings.ocrLang && settings.imageOcr) {
      clearImageOverlays();
      prewarmOcr();
      scanImages(true);
    }
  }

  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== 'local' || !ch.settings) return;
    const old = settings;
    settings = { ...STT.DEFAULTS, ...(ch.settings.newValue || {}) };
    voiceSettingsChanged(); // a new speed or voice applies to what is being read right now
    onSettingsChanged(old);
  });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    switch (msg && msg.type) {
      case 'status':
        if (!IS_TOP) return;
        sendResponse({ active, detected, blocks: stats.blocks, images: stats.images, errors: stats.errors, lastError: stats.lastError, busy: stats.busy || (scanning ? 'Reading text in images…' : ''), lastScanFound: stats.lastScanFound, host: location.hostname });
        return;
      // start/stop run strictly in the order they arrived (a quick on-off-on must not end up "off" because a settings read finished late)
      case 'start': cmdSeq++; autoStarted = false; enqueue(async () => { await loadSettings(); start(); }); break;
      case 'stop': cmdSeq++; enqueue(() => stop()); break;
      case 'snip': if (IS_TOP) loadSettings().then(startSnip); break;
      case 'rescan': if (IS_TOP) loadSettings().then(() => scanImages(true)); break;
      case 'selection': if (IS_TOP) showSelection(msg.text); break;
      case 'read': if (IS_TOP) readAloud(msg); break;
      case 'image-src': if (IS_TOP) loadSettings().then(() => translateImageBySrc(msg.src)); break;
    }
    sendResponse({ ok: true });
  });

  (async function init() {
    if (IS_TOP && speechOk()) { try { speechSynthesis.getVoices(); } catch (e) { /* no speech */ } } // makes Chrome start building its voice list now, not at the first "Read aloud"
    const seq = cmdSeq;
    await loadSettings();
    // The background script knows whether translation is on for this tab (it stays on while you
    // browse inside the tab) or whether this site is on the "always translate" list.
    const r = await bg({ type: 'frame-init' });
    if (orphaned || seq !== cmdSeq) return; // the user already gave a command while we were asking
    if (r && r.active) { autoStarted = !!r.auto; enqueue(() => start()); }
    else if (IS_TOP && (settings.autoSites || []).includes(location.hostname)) { autoStarted = true; enqueue(() => start()); }
  })();
})();
