/* ScreenText Translate: toolbar popup. Vanilla JS, no remote code. */
const $ = (id) => document.getElementById(id);
const MAC = /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent || '');

let settings = { ...STT.DEFAULTS, recentTargets: [] };
let tab = null, url = '', hostname = '', supported = false;
let status = null;           // last tab-status answer (null = no answer)
let checked = false;         // has the first tab-status come back yet?
let warmUntil = 0;           // after starting/changing languages, show "reading" until this time
let reloadingUntil = 0;
let actionError = '';        // an action (like Select area) that the background could not carry out
let fixAction = null;
let shortcuts = { 'toggle-page': 'Alt+T', 'snip-area': 'Alt+Shift+S', 'read-aloud': 'Alt+R' };
let polling = false;

const save = () => { try { return chrome.storage.local.set({ settings }); } catch (e) { return null; } };
const send = (msg) => chrome.runtime.sendMessage(msg);
const nameOf = (c) => STT.name(c);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + 's'}`;

/* ───────────── shortcuts shown as keycaps ───────────── */
const MAC_SYM = { Alt: '⌥', Shift: '⇧', Ctrl: '⌃', MacCtrl: '⌃', Command: '⌘' };
function parseKeys(s) {
  if (!s) return [];
  const parts = s.includes('+') ? s.split('+') : [...s];
  return parts.map((p) => (MAC ? MAC_SYM[p] || p : p));
}
function renderShortcuts() {
  document.querySelectorAll('[data-cmd]').forEach((el) => {
    el.textContent = '';
    for (const k of parseKeys(shortcuts[el.dataset.cmd])) {
      const kb = document.createElement('kbd');
      kb.textContent = k;
      el.appendChild(kb);
    }
  });
  const has = !!shortcuts['toggle-page'];
  $('footText').textContent = has ? 'translates or restores the page' : 'No translate shortcut yet. Add one under Shortcuts.';
}
async function loadShortcuts() {
  try {
    for (const c of await chrome.commands.getAll()) if (c.name in shortcuts) shortcuts[c.name] = c.shortcut || '';
  } catch (e) { /* keep the defaults */ }
  renderShortcuts();
}

/* ───────────── language hero ───────────── */
function renderLangs() {
  const auto = settings.source === 'auto';
  $('sourceName').textContent = auto ? 'Auto-detect' : nameOf(settings.source);
  const sub = $('sourceSub');
  const det = status && status.detected ? STT.norm(status.detected) : null;
  if (auto && det) { sub.textContent = `Found ${nameOf(det)}`; sub.classList.add('found'); }
  else { sub.textContent = auto ? 'Works it out per page' : ''; sub.classList.remove('found'); }
  $('targetName').textContent = nameOf(STT.norm(settings.target) || 'en');
  const swap = $('swap');
  swap.disabled = auto;
  swap.title = auto ? 'Pick a source language to swap' : 'Swap languages';
  $('sourceBtn').setAttribute('aria-label', `Translate from: ${auto ? 'Auto-detect' : nameOf(settings.source)}. Change`);
  $('targetBtn').setAttribute('aria-label', `Translate into: ${nameOf(STT.norm(settings.target) || 'en')}. Change`);
}

function noteTarget(code) {
  settings.recentTargets = [code, ...(settings.recentTargets || []).filter((c) => c !== code)].slice(0, 3);
}
function languagesChanged() {
  save();
  renderLangs();
  renderVoices(); // the voices on offer are the ones that speak the new target language
  if (status && status.active) warmUntil = Date.now() + 4000; // the page restarts itself with the new pair
  render();
  setTimeout(refresh, 500);
}

/* ───────────── searchable language sheet ───────────── */
const ALIASES = { mandarin: 'zh-CN', cantonese: 'zh-TW', farsi: 'fa', tagalog: 'tl', burmese: 'my', chinese: 'zh-CN' };
let sheetFor = null, sheetItems = [], sheetIdx = 0, sheetOpener = null;

function sheetModel(query) {
  const q = query.trim().toLowerCase();
  const all = STT.LANGS.map((l) => ({ code: l[0], name: l[1] }));
  const byCode = (c) => all.find((l) => l.code === c);
  const current = sheetFor === 'source' ? settings.source : STT.norm(settings.target) || 'en';
  const out = [];
  if (q) {
    const hits = [];
    if (sheetFor === 'source' && ('auto-detect'.includes(q) || 'automatic'.startsWith(q) || 'detect'.startsWith(q))) hits.push({ code: 'auto', name: 'Auto-detect', rank: 0 });
    for (const l of all) {
      const n = l.name.toLowerCase();
      let rank = -1;
      if (n.startsWith(q)) rank = 1;
      else if (n.split(/[\s(]+/).some((w) => w.startsWith(q))) rank = 2;
      else if (l.code.toLowerCase() === q || ALIASES[q] === l.code || Object.keys(ALIASES).some((a) => a.startsWith(q) && ALIASES[a] === l.code)) rank = 2;
      else if (n.includes(q)) rank = 3;
      if (rank > 0) hits.push({ ...l, rank });
    }
    hits.sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));
    return { rows: hits.map((h) => ({ type: 'opt', ...h })), current };
  }
  const used = new Set();
  const group = (title, list) => {
    const fresh = list.filter((l, i) => l && !used.has(l.code) && list.indexOf(l) === i);
    if (!fresh.length) return;
    out.push({ type: 'grp', title });
    for (const l of fresh) { used.add(l.code); out.push({ type: 'opt', ...l }); }
  };
  if (sheetFor === 'source') {
    out.push({ type: 'opt', code: 'auto', name: 'Auto-detect', hint: 'Recommended' });
    used.add('auto');
    const det = status && status.detected ? byCode(STT.norm(status.detected)) : null;
    group('This page', [det]);
  } else {
    group('Recent', (settings.recentTargets || []).map(byCode));
    const likely = [];
    for (const l of navigator.languages || [navigator.language]) { const c = STT.norm(l); if (c) likely.push(byCode(c)); }
    group('Your languages', likely);
  }
  group(used.size ? 'All languages' : '', all);
  return { rows: out.filter((r) => r.type !== 'grp' || r.title), current };
}

function renderSheet() {
  const list = $('langList');
  const { rows, current } = sheetModel($('search').value);
  list.textContent = '';
  sheetItems = [];
  if (!rows.length) {
    const li = document.createElement('li');
    li.className = 'none';
    li.setAttribute('role', 'presentation');
    li.textContent = `No language called “${$('search').value.trim()}”. Check the spelling?`;
    list.appendChild(li);
  }
  for (const r of rows) {
    const li = document.createElement('li');
    if (r.type === 'grp') { li.className = 'grp'; li.setAttribute('role', 'presentation'); li.textContent = r.title; list.appendChild(li); continue; }
    li.className = 'opt';
    li.id = 'opt-' + r.code;
    li.setAttribute('role', 'option');
    li.setAttribute('aria-selected', r.code === current ? 'true' : 'false');
    const span = document.createElement('span');
    span.textContent = r.name;
    li.appendChild(span);
    if (r.hint) { const s = document.createElement('small'); s.textContent = r.hint; li.appendChild(s); }
    li.addEventListener('click', () => pick(r.code));
    li.addEventListener('mousemove', () => { const i = sheetItems.indexOf(li); if (i !== sheetIdx) highlight(i, false); });
    list.appendChild(li);
    sheetItems.push(li);
  }
  const start = $('search').value.trim() ? 0 : Math.max(0, sheetItems.findIndex((li) => li.getAttribute('aria-selected') === 'true'));
  highlight(start, true);
}

function highlight(i, scroll) {
  if (!sheetItems.length) { $('search').removeAttribute('aria-activedescendant'); return; }
  sheetIdx = (i + sheetItems.length) % sheetItems.length;
  sheetItems.forEach((li, n) => li.classList.toggle('cur', n === sheetIdx));
  const cur = sheetItems[sheetIdx];
  $('search').setAttribute('aria-activedescendant', cur.id);
  if (scroll) cur.scrollIntoView({ block: 'center' });
  else cur.scrollIntoView({ block: 'nearest' });
}

function openSheet(which, opener) {
  sheetFor = which;
  sheetOpener = opener;
  $('sheetTitle').textContent = which === 'source' ? 'Translate from' : 'Translate into';
  $('search').value = '';
  $('app').inert = true;
  $('sheet').hidden = false;
  renderSheet();
  $('search').focus();
}
function closeSheet() {
  if ($('sheet').hidden) return;
  $('sheet').hidden = true;
  $('app').inert = false;
  sheetFor = null;
  if (sheetOpener) sheetOpener.focus();
}
function pick(code) {
  if (sheetFor === 'source') settings.source = code;
  else { settings.target = code; noteTarget(code); }
  closeSheet();
  languagesChanged();
}

function onSheetKey(e) {
  if (e.key === 'ArrowDown') { e.preventDefault(); highlight(sheetIdx + 1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); highlight(sheetIdx - 1); }
  else if (e.key === 'Enter') {
    e.preventDefault();
    const li = sheetItems[sheetIdx];
    if (li) pick(li.id.slice(4));
  }
}

function swapLangs() {
  if (settings.source === 'auto') return;
  const s = settings.source;
  settings.source = STT.norm(settings.target) || 'en';
  settings.target = s;
  noteTarget(s);
  const b = $('swap');
  b.classList.add('spin');
  setTimeout(() => b.classList.remove('spin'), 250);
  languagesChanged();
}

/* ───────────── status, in plain words ───────────── */
const ICONS = {
  idle: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
  ok: '<circle cx="12" cy="12" r="9"/><path d="m8 12.5 3 3 5-6"/>',
  busy: '<path d="M12 3a9 9 0 1 0 9 9"/>',
  err: '<path d="M12 3.5 2.5 20h19z"/><path d="M12 10v4.5M12 17.2h.01"/>'
};

function reloadTab() {
  reloadingUntil = Date.now() + 2500;
  actionError = '';
  status = null;
  try { chrome.tabs.reload(tab.id); } catch (e) { /* tab is gone */ }
  render();
  setTimeout(refresh, 1200);
}
function openAdvanced() {
  $('settingsBox').open = true;
  $('adv').open = true;
  $('apiKey').scrollIntoView({ block: 'center' });
  $('apiKey').focus();
}
function restart() {
  act('stop').then(() => setTimeout(() => act('start'), 300));
}
function openExtensionPage() {
  try { chrome.tabs.create({ url: 'chrome://extensions/?id=' + chrome.runtime.id }); } catch (e) { /* ignore */ }
}

function friendlyError(raw) {
  const msg = String(raw || '').trim();
  if (/429|too many|rate.?limit|quota/i.test(msg)) {
    return { text: 'Google is asking us to slow down (too many requests). Give it a minute, or add your own API key to skip the queue.', fix: ['Add an API key', openAdvanced] };
  }
  if (/API key|API_KEY|key.*(invalid|not valid)|403|PERMISSION|forbidden/i.test(msg) && settings.apiKey) {
    return { text: "Google didn't accept your API key. It may have a typo, or Cloud Translation isn't enabled for it.", fix: ['Check your key', openAdvanced] };
  }
  if (!navigator.onLine || /Failed to fetch|NetworkError|network|offline|ERR_|timed? ?out|No answer/i.test(msg)) {
    return { text: "Can't reach the translation service. Check your connection, then try again.", fix: ['Try again', restart] };
  }
  if (/Receiving end|Could not establish|context invalidated|No tab|Cannot access/i.test(msg)) {
    return { text: 'This page lost touch with the extension, probably because it updated. A reload reconnects them.', fix: ['Reload tab', reloadTab] };
  }
  return { text: /[.!?”)]$/.test(msg) ? msg : msg + '.', fix: ['Try again', restart] };
}

function unsupportedWhy() {
  if (!url) return "There's no page here to translate. Switch to a tab with a website on it.";
  if (/^chrome-extension:/.test(url)) return "This is an extension's own page, and Chrome keeps other extensions out of those.";
  if (/^(chrome|edge|about|devtools|view-source):/.test(url)) return "Chrome keeps extensions out of its own pages. Open a regular website and I'll be ready.";
  if (/chromewebstore|chrome\.google\.com\/webstore/.test(url)) return 'The Chrome Web Store is off limits to extensions. Any other website will work.';
  return "Chrome doesn't let extensions run on this page. Try a regular website.";
}

function counts() {
  const bits = [];
  if (status.blocks > 0 && settings.pageText) bits.push(plural(status.blocks, 'paragraph'));
  if (status.images > 0 && settings.imageOcr) bits.push(plural(status.images, 'image'));
  return bits.join(' and ');
}
function pairText() {
  const from = status && status.detected ? nameOf(status.detected) : settings.source === 'auto' ? 'Auto-detect' : nameOf(settings.source);
  return `${from} → ${nameOf(STT.norm(settings.target) || 'en')}`;
}

// Works out everything the UI should show from the current facts.
function view() {
  const to = nameOf(STT.norm(settings.target) || 'en');
  const v = { tone: 'idle', text: '', fix: null, pill: ['off', 'Off'], busy: false, active: false };
  if (!supported) { v.text = unsupportedWhy(); return v; }
  if (Date.now() < reloadingUntil) { v.tone = 'busy'; v.text = 'Reloading the tab…'; v.busy = true; v.pill = ['busy', 'Working']; return v; }
  if (!checked) { v.tone = 'busy'; v.text = 'Checking this page…'; v.pill = ['off', 'Off']; return v; }
  if (!status) {
    if (/^file:/.test(url)) {
      v.text = "I can't see inside local files yet. Turn on “Allow access to file URLs” on the extension's details page.";
      v.fix = ['Open extension page', openExtensionPage];
    } else {
      v.text = "I can't reach this page. It was probably open before the extension was installed or updated. A reload usually sorts it out.";
      v.fix = ['Reload tab', reloadTab];
    }
    v.tone = 'err'; v.pill = ['err', 'Needs reload'];
    return v;
  }
  v.active = !!status.active;
  if (!v.active) {
    if (actionError) { v.tone = 'err'; v.text = actionError; v.fix = ['Reload tab', reloadTab]; v.pill = ['err', 'Problem']; return v; }
    const what = settings.pageText && settings.imageOcr ? 'page text and the words inside images' : settings.pageText ? 'page text' : settings.imageOcr ? 'the words inside images' : 'nothing yet (both switches in Settings are off)';
    v.text = `Ready when you are. I'll turn ${what} into ${to}.`;
    return v;
  }
  const warming = Date.now() < warmUntil && !status.blocks && !status.images;
  if (status.lastError && !status.busy) {
    const f = friendlyError(status.lastError);
    v.tone = 'err'; v.text = f.text; v.fix = f.fix; v.pill = ['err', 'Problem'];
    return v;
  }
  if (actionError) { v.tone = 'err'; v.text = actionError; v.fix = ['Reload tab', reloadTab]; v.pill = ['err', 'Problem']; return v; }
  const c = counts();
  if (status.busy || warming) {
    v.tone = 'busy'; v.busy = true; v.pill = ['busy', 'Working'];
    v.text = (status.busy || 'Reading this page…') + (c ? ` ${c.charAt(0).toUpperCase() + c.slice(1)} done so far.` : '');
    return v;
  }
  v.pill = ['on', 'On'];
  if (c) {
    v.tone = 'ok';
    v.text = `Translated ${c} · ${pairText()}`;
    if (settings.imageOcr && status.lastScanFound === 0) v.text += '. The last rescan found no text in images.';
  } else {
    v.text = `All quiet. Nothing to translate yet (${pairText()}). New text is picked up as it appears.`;
  }
  return v;
}

let shown = { text: null, tone: null };
function render() {
  const v = view();
  const active = v.active;
  document.body.classList.toggle('is-active', active);

  $('pill').dataset.state = v.pill[0];
  $('pillText').textContent = v.pill[1];

  const t = $('toggle');
  $('toggleLabel').textContent = active ? 'Show original' : 'Translate this page';
  t.dataset.mode = active ? 'active' : 'idle';
  t.classList.toggle('busy', v.busy);
  t.disabled = !supported;
  t.setAttribute('aria-busy', v.busy ? 'true' : 'false');

  $('snip').disabled = !supported;
  $('read').disabled = !supported || !STT.speech.supported();
  $('read').title = STT.speech.supported() ? 'Reads the selected text, or the text on the screen. Press again to pause or resume.' : 'This browser has no speech voices.';
  const rescan = $('rescan');
  rescan.disabled = !supported || !active;
  rescan.title = supported && !active ? 'Turn translation on first' : '';

  if (v.text !== shown.text) {
    const p = $('status');
    p.textContent = v.text;
    if (shown.text !== null) { p.classList.remove('fresh'); void p.offsetWidth; p.classList.add('fresh'); } // a quiet fade when the words change, none on first paint
    shown.text = v.text;
  }
  if (v.tone !== shown.tone) {
    $('statusBox').dataset.tone = v.tone;
    $('statusIcon').innerHTML = ICONS[v.tone] || ICONS.idle;
    shown.tone = v.tone;
  }
  const fix = $('fix');
  fixAction = v.fix ? v.fix[1] : null;
  fix.hidden = !v.fix;
  if (v.fix && fix.textContent !== v.fix[0]) fix.textContent = v.fix[0];
  renderLangs();
}

async function refresh() {
  if (polling) return;
  polling = true;
  try {
    if (supported) {
      try { const r = await send({ type: 'tab-status', tabId: tab.id }); status = (r && r.status) || null; } catch (e) { status = null; }
    }
    checked = true;
    render();
  } finally { polling = false; }
}

async function act(action) {
  let ok = true;
  actionError = '';
  try {
    const r = await send({ type: 'tab-action', tabId: tab.id, action });
    if (r && r.ok === false) ok = false;
  } catch (e) { ok = false; }
  if (action === 'start') { warmUntil = Date.now() + 6000; status = { ...(status || {}), active: true, blocks: (status && status.blocks) || 0, images: (status && status.images) || 0 }; }
  if (action === 'stop') { status = { ...(status || {}), active: false, busy: '', lastError: '' }; warmUntil = 0; }
  if (!ok && action === 'snip') actionError = "I couldn't start the area picker on this page. Reloading the tab usually fixes it.";
  if (!ok && action === 'rescan') actionError = "I couldn't scan this page. Reloading the tab usually fixes it.";
  if (!ok && action === 'read') actionError = "I couldn't start reading on this page. Reloading the tab usually fixes it.";
  render();
  setTimeout(refresh, 350);
  return ok;
}

/* ───────────── neural voice (local AI voice, English) ───────────── */
let neural = { state: 'none', cached: false, gpu: null, progress: 0, error: '', mb: 326 };
let neuralTimer = null, neuralCtx = null;
const hasGpu = async () => { try { return !!(navigator.gpu && (await navigator.gpu.requestAdapter())); } catch (e) { return false; } };

async function pollNeural() {
  try { const r = await send({ type: 'tts-status' }); if (r && r.ok) neural = { ...neural, ...r }; } catch (e) { /* engine not reachable yet */ }
  if (neural.state === 'ready' && settings.engine !== 'neural' && neuralWanted) { settings.engine = 'neural'; save(); neuralWanted = false; }
  renderNeural();
  clearTimeout(neuralTimer);
  if (neural.state === 'loading') neuralTimer = setTimeout(pollNeural, 1000);
}
let neuralWanted = false; // the user picked "Neural": switch it on as soon as the model is ready

function renderNeural() {
  const sel = $('engine'), box = $('neuralBox'), help = $('engineHelp');
  const usable = neural.cached || neural.state === 'ready';
  const wantsNeural = settings.engine === 'neural' || neuralWanted;
  $('engineBox').hidden = !STT.speech.supported();
  sel.value = wantsNeural ? 'neural' : 'browser';
  sel.querySelector('option[value=neural]').disabled = neural.gpu === false;
  box.hidden = !wantsNeural || neural.gpu === false;
  const loading = neural.state === 'loading';
  $('neuralBarBox').hidden = !loading;
  $('neuralBar').style.width = (neural.progress || 0) + '%';
  $('neuralBarBox').setAttribute('aria-valuenow', String(neural.progress || 0));
  const get = $('neuralGet'), drop = $('neuralDrop');
  get.hidden = usable && !loading && neural.state !== 'error';
  get.disabled = loading;
  get.textContent = loading ? (neural.progress < 99 ? `Downloading… ${neural.progress}%` : 'Starting…') : neural.state === 'error' ? 'Try again' : `Download voice model (${neural.mb} MB, once)`;
  drop.hidden = !usable || loading;
  $('neuralVoice').value = settings.neuralVoice || 'af_heart';
  $('neuralVoice').disabled = $('neuralTest').disabled = !usable;
  if (neural.gpu === false) help.textContent = 'The neural voice needs WebGPU graphics, which this browser or computer does not offer. Browser voices still work.';
  else if (neural.state === 'error') help.textContent = neural.error || 'The neural voice could not start.';
  else if (wantsNeural && !usable) help.textContent = `A realistic AI voice that runs on your own graphics card. It downloads a ${neural.mb} MB model once; nothing you read is sent anywhere. English only: other languages use browser voices.`;
  else if (wantsNeural) help.textContent = 'Active for English. Other languages use browser voices. The first sentence takes a few seconds to start.';
  else help.textContent = usable ? 'Switch to the neural voice for a more human, expressive reading (English).' : 'Optional: a realistic AI voice that runs on your own graphics card (English).';
}

function bindNeural() {
  const sel = $('engine');
  hasGpu().then((g) => { neural.gpu = g; renderNeural(); });
  sel.onchange = () => {
    stopPreview();
    if (sel.value === 'browser') { neuralWanted = false; settings.engine = 'browser'; save(); renderNeural(); return; }
    neuralWanted = true;
    pollNeural().then(() => { if (neural.cached || neural.state === 'ready') { settings.engine = 'neural'; save(); neuralWanted = false; renderNeural(); } });
    renderNeural();
  };
  $('neuralGet').onclick = async () => { neural.state = 'loading'; neural.progress = 0; neural.error = ''; renderNeural(); try { await send({ type: 'tts-load' }); } catch (e) { /* shown by the next poll */ } pollNeural(); };
  $('neuralDrop').onclick = async () => {
    stopPreview();
    try { await send({ type: 'tts-remove' }); } catch (e) { /* ignore */ }
    neural = { ...neural, state: 'none', cached: false, progress: 0, error: '' };
    neuralWanted = false; settings.engine = 'browser'; save(); renderNeural();
  };
  $('neuralVoice').onchange = (e) => { settings.neuralVoice = e.target.value; save(); previewNeural(); };
  $('neuralTest').onclick = () => (previewing ? stopPreview() : previewNeural());
  if (settings.engine === 'neural') pollNeural(); else renderNeural();
}

async function previewNeural() {
  stopPreview();
  previewing = true;
  $('neuralTest').textContent = 'Stop';
  const done = () => { previewing = false; $('neuralTest').textContent = 'Preview'; };
  try {
    if (!neuralCtx || neuralCtx.state === 'closed') neuralCtx = new AudioContext({ sampleRate: 24000 });
    await neuralCtx.resume();
    const r = await send({ type: 'tts-synth', text: STT.speech.sample('en'), voice: settings.neuralVoice || 'af_heart', speed: Math.min(2, Math.max(0.5, Number(settings.voiceRate) || 1)) });
    if (!previewing) return;
    if (!r || !r.ok) throw new Error((r && r.error) || 'no answer');
    const bin = atob(r.pcm), n = bin.length >> 1, f = new Float32Array(n);
    for (let i = 0; i < n; i++) { let v = bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8); if (v & 0x8000) v -= 0x10000; f[i] = v / 32768; }
    const b = neuralCtx.createBuffer(1, n, r.sr || 24000); b.copyToChannel(f, 0);
    const s = neuralCtx.createBufferSource(); s.buffer = b; s.connect(neuralCtx.destination); s.onended = done; s.start();
    neuralPreviewSrc = s;
  } catch (e) { done(); $('engineHelp').textContent = 'Preview failed: ' + String((e && e.message) || e); }
}
let neuralPreviewSrc = null;

/* ───────────── voice (read aloud) ───────────── */
let voiceList = [];     // voices that can speak the target language, best first
let previewing = false;
const targetCode = () => STT.norm(settings.target) || 'en';
const rateLabel = (v) => `${+Number(v).toFixed(2)}×`;
const NATURAL = /natural|neural|premium|enhanced|^google/i;

function stopPreview() {
  try { speechSynthesis.cancel(); } catch (e) { /* no speech */ }
  if (neuralPreviewSrc) { try { neuralPreviewSrc.onended = null; neuralPreviewSrc.stop(); } catch (e) { /* ended */ } neuralPreviewSrc = null; }
  previewing = false;
  $('voiceTest').textContent = 'Preview';
  $('neuralTest').textContent = 'Preview';
}
function preview() {
  if (previewing) return stopPreview();
  const code = targetCode();
  const pick = voiceList.find((v) => v.voiceURI === $('voice').value) || voiceList[0];
  const u = new SpeechSynthesisUtterance(STT.speech.sample(code));
  u.lang = pick ? pick.lang : code;
  if (pick) u.voice = pick;
  u.rate = Math.min(2, Math.max(0.5, Number(settings.voiceRate) || 1));
  u.onend = u.onerror = () => { previewing = false; $('voiceTest').textContent = 'Preview'; };
  try { speechSynthesis.cancel(); } catch (e) { /* none */ }
  previewing = true;
  $('voiceTest').textContent = 'Stop';
  setTimeout(() => { try { speechSynthesis.speak(u); } catch (e) { stopPreview(); } }, 60); // a speak() right after cancel() can be dropped
}

async function renderVoices() {
  const box = $('voiceBox'), sel = $('voice'), help = $('voiceHelp'), test = $('voiceTest');
  const ok = STT.speech.supported();
  box.hidden = $('offlineVoices').closest('.row').hidden = $('readBox').hidden = !ok;
  if (!ok) return;
  const code = targetCode();
  $('voiceLabel').textContent = `Voice for ${nameOf(code)}`;
  const all = await STT.speech.loadVoices(speechSynthesis);
  if (code !== targetCode()) return; // the language changed while the list was loading
  voiceList = STT.speech.rankVoices(all, code, { offlineOnly: !!settings.offlineVoices });
  sel.textContent = '';
  if (!voiceList.length) {
    const o = document.createElement('option'); o.textContent = `No ${nameOf(code)} voice installed`; sel.appendChild(o);
    sel.disabled = test.disabled = true;
    help.textContent = settings.offlineVoices && all.some((v) => STT.speech.langMatch(v.lang, STT.speech.voiceLangs(code)))
      ? 'Only online voices exist for this language. Turn off “Offline voices only” to use them.'
      : `This computer has no ${nameOf(code)} voice, so reading would sound wrong. Add one in your system's speech settings (Windows: Settings, Time & language, Speech), then reopen this popup.`;
    return;
  }
  sel.disabled = test.disabled = false;
  const auto = document.createElement('option'); auto.value = ''; auto.textContent = `Automatic: ${STT.speech.voiceLabel(voiceList[0])}`; sel.appendChild(auto);
  for (const v of voiceList) { const o = document.createElement('option'); o.value = v.voiceURI; o.textContent = STT.speech.voiceLabel(v); sel.appendChild(o); }
  const saved = (settings.voices || {})[code] || (settings.voices || {})[code.split('-')[0]] || '';
  sel.value = voiceList.some((v) => v.voiceURI === saved) ? saved : '';
  help.textContent = NATURAL.test(voiceList[0].name || '') ? 'Automatic picks the most natural voice installed.' : 'Automatic picks the best voice installed. Microsoft Edge also includes very natural “Natural” voices.';
}

function bindVoice() {
  const rate = $('voiceRate');
  rate.value = settings.voiceRate || 1;
  $('rateOut').textContent = rateLabel(rate.value);
  rate.oninput = () => { settings.voiceRate = +rate.value; $('rateOut').textContent = rateLabel(rate.value); };
  rate.onchange = () => save();
  $('voice').onchange = (e) => {
    const code = targetCode();
    const next = { ...(settings.voices || {}) };
    if (e.target.value) next[code] = e.target.value; else delete next[code];
    settings.voices = next;
    save();
    preview(); // hear it at once
  };
  $('voiceTest').onclick = preview;
  const off = $('offlineVoices');
  off.checked = !!settings.offlineVoices;
  off.onchange = (e) => { settings.offlineVoices = e.target.checked; save(); stopPreview(); renderVoices(); };
  window.addEventListener('pagehide', stopPreview);
  try { speechSynthesis.addEventListener('voiceschanged', () => { if (!previewing) renderVoices(); }); } catch (e) { /* no speech */ } // Chrome's list grows after start-up
  renderVoices();
}

/* ───────────── settings fields ───────────── */
function bindSettings() {
  const bool = { pageText: true, imageOcr: true, hoverOriginal: true, keepOnNavigate: true, persistCache: true };
  for (const k of Object.keys(bool)) {
    $(k).checked = k === 'keepOnNavigate' || k === 'persistCache' ? settings[k] !== false : !!settings[k];
    $(k).onchange = (e) => {
      settings[k] = e.target.checked;
      save();
      if (k === 'pageText' || k === 'imageOcr') { if (status && status.active) warmUntil = Date.now() + 3000; render(); }
    };
  }
  bindVoice();
  bindNeural();
  const opts = [['auto', 'Auto (match the page)'], ...STT.ocrOptions().sort((a, b) => a[1].localeCompare(b[1]))];
  const sel = $('ocrLang');
  sel.textContent = '';
  for (const [v, label] of opts) { const o = document.createElement('option'); o.value = v; o.textContent = label; sel.appendChild(o); }
  sel.value = settings.ocrLang || 'auto';
  sel.onchange = (e) => { settings.ocrLang = e.target.value; save(); };

  $('apiKey').value = settings.apiKey || '';
  $('adv').open = !!settings.apiKey;
  const commit = () => {
    settings.apiKey = $('apiKey').value.trim();
    save();
    const b = $('saveKey');
    b.textContent = settings.apiKey ? 'Saved' : 'Cleared';
    setTimeout(() => (b.textContent = 'Save'), 1400);
  };
  $('saveKey').onclick = commit;
  $('apiKey').onkeydown = (e) => { if (e.key === 'Enter') commit(); };

  const auto = $('auto');
  auto.checked = !!hostname && (settings.autoSites || []).includes(hostname);
  auto.disabled = !hostname || !supported;
  $('auto').closest('.row').classList.toggle('off', auto.disabled);
  $('autoLabel').textContent = hostname && supported ? `Always translate ${hostname}` : 'Always translate this site';
  auto.onchange = (e) => {
    const set = new Set(settings.autoSites || []);
    if (e.target.checked) set.add(hostname); else set.delete(hostname);
    settings.autoSites = [...set];
    save();
    if (e.target.checked && supported && !(status && status.active)) act('start');
  };
}

/* ───────────── wiring ───────────── */
function wire() {
  $('sourceBtn').onclick = () => openSheet('source', $('sourceBtn'));
  $('targetBtn').onclick = () => openSheet('target', $('targetBtn'));
  $('swap').onclick = swapLangs;
  $('sheetBack').onclick = closeSheet;
  $('search').oninput = renderSheet;
  $('search').onkeydown = onSheetKey;
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('sheet').hidden) { e.preventDefault(); closeSheet(); } });

  $('toggle').onclick = () => act(status && status.active ? 'stop' : 'start');
  $('snip').onclick = async () => { if (await act('snip')) window.close(); };
  $('read').onclick = async () => { stopPreview(); if (await act('read')) window.close(); };
  $('rescan').onclick = () => { warmUntil = Date.now() + 2500; shown.text = null; $('status').textContent = 'Scanning the visible part of the page…'; $('statusBox').dataset.tone = 'busy'; shown.tone = 'busy'; act('rescan'); };
  $('fix').onclick = () => { if (fixAction) fixAction(); };
  $('shortcuts').onclick = () => { try { chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }); } catch (e) { /* ignore */ } };
}

function tick() {
  refresh().finally(() => setTimeout(tick, 1000));
}

async function init() {
  wire();
  renderShortcuts();
  try {
    const { settings: s } = await chrome.storage.local.get('settings');
    settings = { ...STT.DEFAULTS, recentTargets: [], ...(s || {}) };
  } catch (e) { /* defaults */ }
  settings.recentTargets = (settings.recentTargets || []).map(STT.norm).filter(Boolean).slice(0, 3);
  try { [tab] = await chrome.tabs.query({ active: true, currentWindow: true }); } catch (e) { tab = null; }
  url = (tab && tab.url) || '';
  supported = !!(tab && tab.id != null) && /^(https?|file|ftp):/.test(url) && !/^https:\/\/(chromewebstore\.google\.com|chrome\.google\.com\/webstore)/.test(url);
  try { hostname = new URL(url).hostname; } catch (e) { hostname = ''; }
  $('site').textContent = hostname || (url ? url.split(':')[0] + ' page' : '');
  $('site').title = url;

  bindSettings();
  renderLangs();
  render();
  loadShortcuts();
  tick();
}

init();
