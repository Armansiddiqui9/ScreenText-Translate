#!/usr/bin/env node
// Dev-only portability check (not shipped logic). Run:  node tests/portability/check.js
// Validates manifest.json, that every referenced file exists, that the declared minimum Chrome version covers the APIs
// the code uses, that permissions are all used, that no remote code is loaded, and reports lib/ sizes.
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const rel = (p) => path.join(ROOT, p);
const exists = (p) => fs.existsSync(rel(p));
const read = (p) => fs.readFileSync(rel(p), 'utf8');
let fails = 0, warns = 0;
const ok = (m) => console.log('  ok    ' + m);
const bad = (m) => { fails++; console.log('  FAIL  ' + m); };
const warn = (m) => { warns++; console.log('  warn  ' + m); };
const check = (cond, good, err) => (cond ? ok(good) : bad(err || good));
const mb = (n) => (n / 1048576).toFixed(2) + ' MB';

function pngSize(p) {
  const b = fs.readFileSync(rel(p));
  if (b.length < 24 || b.toString('latin1', 1, 4) !== 'PNG') return null;
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
}
function walk(dir) {
  const out = [];
  for (const e of fs.readdirSync(rel(dir), { withFileTypes: true })) {
    const p = path.posix.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p)); else out.push(p);
  }
  return out;
}

/* ───────── manifest ───────── */
console.log('manifest.json');
let m;
try { m = JSON.parse(read('manifest.json')); ok('parses as JSON'); } catch (e) { console.log('  FAIL  manifest.json: ' + e.message); process.exit(1); }
check(m.manifest_version === 3, 'manifest_version 3');
check(/^\d+(\.\d+){0,3}$/.test(m.version || ''), 'version "' + m.version + '" is valid', 'version "' + m.version + '" is not 1-4 dot-separated integers');
check(!!m.name && m.name.length <= 75, 'name present and <= 75 chars');
check(!!m.description && m.description.length <= 132, 'description present and <= 132 chars (store limit)', 'description missing or longer than 132 chars (' + (m.description || '').length + ')');
const minChrome = parseInt(m.minimum_chrome_version, 10);
check(Number.isFinite(minChrome), 'minimum_chrome_version = ' + m.minimum_chrome_version, 'minimum_chrome_version missing');

const files = new Set();
Object.values(m.icons || {}).forEach((f) => files.add(f));
if (m.action) { if (m.action.default_popup) files.add(m.action.default_popup); Object.values(m.action.default_icon || {}).forEach((f) => files.add(f)); }
if (m.background && m.background.service_worker) files.add(m.background.service_worker);
(m.content_scripts || []).forEach((c) => [...(c.js || []), ...(c.css || [])].forEach((f) => files.add(f)));
(m.web_accessible_resources || []).forEach((w) => (w.resources || []).forEach((f) => !/[*]/.test(f) && files.add(f)));
for (const f of files) check(exists(f), 'referenced file exists: ' + f, 'MISSING referenced file: ' + f);
for (const [sz, f] of Object.entries(m.icons || {})) {
  if (!exists(f)) continue;
  const d = pngSize(f);
  check(d && d.w === +sz && d.h === +sz, `icon ${f} is ${sz}x${sz}`, `icon ${f} is ${d ? d.w + 'x' + d.h : 'not a PNG'}, expected ${sz}x${sz}`);
}

/* ───────── html pages: scripts/styles they load ───────── */
console.log('html pages');
for (const page of ['popup.html', 'offscreen.html']) {
  if (!exists(page)) { bad('missing ' + page); continue; }
  const html = read(page);
  for (const mm of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
    const u = mm[1];
    if (/^https?:|^\/\//.test(u)) { bad(`${page} loads remote resource ${u}`); continue; }
    if (/^(data:|#|javascript:)/.test(u)) { if (/^javascript:/.test(u)) bad(`${page} has a javascript: URL`); continue; }
    check(exists(u), `${page} -> ${u}`, `${page} references missing ${u}`);
  }
  check(!/<script(?![^>]*\bsrc=)[^>]*>[^<]/i.test(html), `${page} has no inline script (extension CSP)`, `${page} has an inline script, blocked by CSP`);
}

/* ───────── CSP / remote code ───────── */
console.log('CSP and remote code');
const csp = (m.content_security_policy && m.content_security_policy.extension_pages) || '';
check(/script-src[^;]*'self'/.test(csp), 'CSP script-src allows only self + wasm', 'CSP script-src missing \'self\'');
check(/'wasm-unsafe-eval'/.test(csp), "CSP has 'wasm-unsafe-eval' (needed by the OCR engine)");
check(!/unsafe-eval'(?!.*wasm)|'unsafe-inline'|https?:/.test(csp.replace("'wasm-unsafe-eval'", '')), 'CSP has no unsafe-eval / unsafe-inline / remote script hosts');
const own = ['background.js', 'content.js', 'offscreen.js', 'popup.js', 'langs.js', 'speech.js'];
for (const f of own) {
  if (!exists(f)) { bad('missing ' + f); continue; }
  const s = read(f);
  check(!/\beval\s*\(|new Function\s*\(/.test(s), f + ': no eval / new Function', f + ' uses eval or new Function');
  check(!/importScripts\(\s*['"]https?:/.test(s) && !/createElement\(['"]script['"]\)/.test(s), f + ': no remote or dynamic script loading', f + ' loads scripts dynamically or remotely');
}

/* ───────── permissions vs API use ───────── */
console.log('permissions');
const src = own.filter(exists).map(read).join('\n');
const PERM_API = { activeTab: null, scripting: /chrome\.scripting\./, storage: /chrome\.storage\./, offscreen: /chrome\.offscreen\./, contextMenus: /chrome\.contextMenus\./, tabs: /chrome\.tabs\./, alarms: /chrome\.alarms\./, downloads: /chrome\.downloads\./, clipboardWrite: /clipboard/i };
const allowed = new Set(['activeTab', 'scripting', 'storage', 'offscreen', 'contextMenus']);
for (const p of m.permissions || []) {
  if (!allowed.has(p)) warn(`permission "${p}" is not on the reviewed list; is it justified?`);
  const re = PERM_API[p];
  if (re === undefined) continue;
  if (re === null) { ok('permission activeTab (kept so "site access: on click" setups still work; captureVisibleTab/executeScript)'); continue; }
  check(re.test(src), `permission "${p}" is used`, `permission "${p}" is declared but never used`);
}
if (/chrome\.tabs\.(query|get|sendMessage|create|reload)/.test(src) && !(m.permissions || []).includes('tabs')) ok('no "tabs" permission needed (host permissions expose tab URLs)');
check(JSON.stringify(m.host_permissions) === '["<all_urls>"]', 'host_permissions = <all_urls> (content scripts, image fetch, translation endpoints)', 'host_permissions changed: ' + JSON.stringify(m.host_permissions));
const apiUsed = [...new Set([...src.matchAll(/chrome\.([a-zA-Z]+)\./g)].map((x) => x[1]))].sort();
console.log('  info  chrome.* namespaces used: ' + apiUsed.join(', '));
const declared = new Set(m.permissions || []);
for (const ns of apiUsed) {
  if (['runtime', 'i18n', 'extension', 'action', 'commands', 'tabs'].includes(ns)) continue; // tabs: only tab.url/title need a permission; host permissions cover them
  if (!declared.has(ns)) bad(`chrome.${ns} is used but permission "${ns}" is not declared`);
}

/* ───────── minimum Chrome version vs API use ───────── */
console.log('minimum Chrome version vs APIs');
const NEEDS = [
  [/chrome\.runtime\.getContexts\s*\)?\s*\{|chrome\.runtime\.getContexts\(/, 116, 'runtime.getContexts', true],
  [/chrome\.offscreen\.createDocument/, 109, 'offscreen.createDocument'],
  [/storage\.session\.setAccessLevel/, 102, 'storage.session.setAccessLevel'],
  [/chrome\.storage\.session/, 102, 'storage.session'],
  [/AbortSignal\.timeout/, 103, 'AbortSignal.timeout'],
  [/structuredClone\(/, 98, 'structuredClone'],
  [/\.findLast\(|\.findLastIndex\(/, 97, 'Array.findLast'],
  [/\.toSorted\(|\.toReversed\(|\.toSpliced\(/, 110, 'Array.toSorted'],
  [/Object\.groupBy|Map\.groupBy/, 117, 'Object.groupBy'],
  [/Promise\.withResolvers/, 119, 'Promise.withResolvers'],
  [/Array\.fromAsync/, 121, 'Array.fromAsync'],
  [/Set\.prototype\.(union|intersection)|\.isSubsetOf\(/, 122, 'Set methods'],
  [/Intl\.Segmenter/, 87, 'Intl.Segmenter (read aloud)'],
  [/\.checkVisibility\(/, 105, 'Element.checkVisibility (read aloud; guarded)', true],
  [/color-mix\(/, 111, 'CSS color-mix (read-aloud highlight)']
];
for (const [re, v, name, guarded] of NEEDS) {
  if (!re.test(src)) continue;
  check(minChrome >= v, `${name} needs Chrome ${v} <= minimum ${minChrome}`, `${name} needs Chrome ${v} but minimum_chrome_version is ${minChrome}${guarded ? ' (guarded?)' : ''}`);
}
// optional APIs must be guarded
for (const [re, name] of [[/window\.navigation\b/, 'Navigation API'], [/speechSynthesis/, 'speechSynthesis'], [/chrome\.i18n\.detectLanguage/, 'i18n.detectLanguage']]) {
  if (!re.test(read('content.js'))) continue;
  const lines = read('content.js').split('\n');
  const idx = lines.findIndex((l) => re.test(l) && !/^\s*(\/\/|\*|\/\*)/.test(l)); // first real use, not a comment
  const around = lines.slice(Math.max(0, idx - 6), idx + 1).join('\n');
  check(/try\s*\{|if\s*\(|&&/.test(around), `${name} use looks guarded (content.js:${idx + 1})`, `${name} used without guard near content.js:${idx + 1}`);
}

/* ───────── lib files ───────── */
console.log('lib/ (OCR engine)');
const need = [
  'lib/tesseract.min.js', 'lib/worker.min.js',
  'lib/core/tesseract-core-lstm.wasm.js', 'lib/core/tesseract-core-simd-lstm.wasm.js',
  'lib/lang/eng.traineddata.gz'
];
for (const f of need) {
  if (!exists(f)) { bad('MISSING ' + f); continue; }
  const sz = fs.statSync(rel(f)).size;
  check(sz > 10000, `${f} present (${mb(sz)})`, `${f} is suspiciously small (${sz} bytes)`);
}
if (exists('lib/lang/eng.traineddata.gz')) {
  const b = fs.readFileSync(rel('lib/lang/eng.traineddata.gz'));
  check(b[0] === 0x1f && b[1] === 0x8b, 'eng.traineddata.gz is gzip data', 'eng.traineddata.gz is not gzip (corrupt or a git-lfs pointer?)');
  check(b.length > 1e6, 'eng.traineddata.gz is > 1 MB (not an LFS pointer)', 'eng.traineddata.gz is too small');
}
// the code must point at files that exist (offscreen.js paths)
const off = read('offscreen.js');
const lp = /LOCAL_LANGS\s*=\s*\{([^}]*)\}/.exec(off);
if (lp) for (const mm of lp[1].matchAll(/'([^']+\.gz)'/g)) check(exists(mm[1]), 'offscreen LOCAL_LANGS file exists: ' + mm[1], 'offscreen LOCAL_LANGS points at missing ' + mm[1]);
check(/corePath:\s*chrome\.runtime\.getURL\('lib\/core'\)/.test(off), "offscreen corePath is the lib/core folder (worker picks the SIMD or non-SIMD core by itself)");
check(/MIRRORS/.test(off) && (off.match(/https:\/\//g) || []).length >= 3, 'offscreen has fallback download mirrors');
const wk = read('lib/worker.min.js');
check(/tesseract-core-simd-lstm\.wasm\.js/.test(wk) && /tesseract-core-lstm\.wasm\.js/.test(wk), 'worker.min.js selects between simd-lstm and plain lstm cores');
check(/createWorker\([^,]+,\s*1,/.test(off), 'createWorker uses OEM 1 (LSTM only), matching the lstm core files shipped');

const all = walk('lib').map((f) => [f, fs.statSync(rel(f)).size]).sort((a, b) => b[1] - a[1]);
const libTotal = all.reduce((s, x) => s + x[1], 0);
console.log('  info  lib/ files:');
all.forEach(([f, s]) => console.log('        ' + mb(s).padStart(9) + '  ' + f));
console.log('        ' + mb(libTotal).padStart(9) + '  lib/ total');
// anything in lib/ that nothing refers to?
const refs = [read('offscreen.js'), read('offscreen.html'), read('background.js'), read('popup.html'), JSON.stringify(m)].join('\n');
for (const [f] of all) {
  if (/LICENSE/i.test(f)) continue;
  const base = path.posix.basename(f);
  if (!refs.includes(base) && !refs.includes(f) && !/lib\/core'|lib\/lang/.test(refs)) warn('lib file not referenced anywhere: ' + f);
}
let pkg = 0;
for (const f of walk('.').filter((p) => !/^(tests|docs|\.git|node_modules)\//.test(p))) pkg += fs.statSync(rel(f)).size;
console.log('  info  extension size without tests/docs: ' + mb(pkg) + ' (lib is ' + Math.round((libTotal / pkg) * 100) + '%)');
check(pkg < 60 * 1048576, 'package under 60 MB (OCR engine + the neural voice runtime; the 326 MB voice model is downloaded on demand, never packaged)', 'package is larger than 60 MB');
const docs = exists('docs') ? walk('docs').reduce((s, f) => s + fs.statSync(rel(f)).size, 0) : 0;
if (docs > 1048576) warn('docs/ is ' + mb(docs) + ' (screenshots); exclude it from the store package');

/* ───────── summary ───────── */
console.log(`\n${fails ? 'FAILED' : 'PASSED'}: ${fails} failure(s), ${warns} warning(s)`);
process.exit(fails ? 1 : 0);
