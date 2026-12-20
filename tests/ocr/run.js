#!/usr/bin/env node
'use strict';
/*
 * End-to-end OCR harness (DEV ONLY - not part of the extension, not referenced by manifest.json).
 *
 *   node tests/ocr/run.js [options]
 *
 * It starts a local http server for the project folder, launches installed Chrome/Edge headless (puppeteer-core),
 * opens tests/ocr/harness.html (lib/tesseract.min.js + the REAL offscreen.js behind a tiny chrome.* stub), generates the
 * test images (tests/ocr/images, once), posts them exactly like background.js does and prints a table with
 * timings, character accuracy and paragraph-structure scores.
 *
 * Options
 *   --js <file>      offscreen script to test, relative to the project root (default offscreen.js;
 *                    e.g. tests/ocr/baseline/offscreen.before.js for the pre-tuning version)
 *   --only a,b       only these case ids          --list     list case ids
 *   --cores N        hardwareConcurrency the page sees (default 4 -> 3 workers, like a normal laptop)
 *   --reps N         warm repetitions per image (default 2, median is shown)
 *   --regen          regenerate the images        --prof     per-stage + per-tile profile
 *   --text           print the OCR paragraphs     --bad      print structure errors per case
 *   --json <file>    write the raw results
 *
 * Dependencies live OUTSIDE the project (default D:/tmp/stt-e2e, override with STT_E2E_DIR): puppeteer-core is
 * installed there automatically on first run (needs npm + internet once). Language data for spa/fra/deu is downloaded
 * once into <dir>/lang and served to the page in place of the CDN.
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const { execFileSync } = require('child_process');
const { createRequire } = require('module');

const ROOT = path.resolve(__dirname, '..', '..');
const DIR = process.env.STT_E2E_DIR || (process.platform === 'win32' ? 'D:/tmp/stt-e2e' : path.join(require('os').tmpdir(), 'stt-e2e'));
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf('--' + n); return i < 0 ? d : (args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : true); };
const JS = opt('js', 'offscreen.js'), CORES = +opt('cores', 4), REPS = +opt('reps', 2);

function chromePath() {
  const c = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
  const p = c.find((x) => x && fs.existsSync(x));
  if (!p) throw new Error('No Chrome/Edge found; set CHROME_PATH');
  return p;
}
function loadPuppeteer() {
  fs.mkdirSync(DIR, { recursive: true });
  if (!fs.existsSync(path.join(DIR, 'node_modules', 'puppeteer-core'))) {
    console.log('installing puppeteer-core into ' + DIR + ' ...');
    if (!fs.existsSync(path.join(DIR, 'package.json'))) fs.writeFileSync(path.join(DIR, 'package.json'), '{"name":"stt-e2e","private":true}');
    execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['i', 'puppeteer-core'], { cwd: DIR, stdio: 'inherit', shell: process.platform === 'win32' });
  }
  return createRequire(path.join(DIR, 'x.js'))('puppeteer-core');
}
async function ensureLangs(codes) {
  const dir = path.join(DIR, 'lang');
  fs.mkdirSync(dir, { recursive: true });
  for (const c of codes) {
    const f = path.join(dir, c + '.traineddata.gz');
    if (fs.existsSync(f) && fs.statSync(f).size > 50000) continue;
    if (c === 'eng') { fs.copyFileSync(path.join(ROOT, 'lib/lang/eng.traineddata.gz'), f); continue; }
    console.log('downloading ' + c + ' language data ...');
    const r = await fetch(`https://cdn.jsdelivr.net/npm/@tesseract.js-data/${c}@1.0.0/4.0.0_best_int/${c}.traineddata.gz`);
    if (!r.ok) throw new Error('download failed: ' + c);
    fs.writeFileSync(f, Buffer.from(await r.arrayBuffer()));
  }
}
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.jpg': 'image/jpeg', '.png': 'image/png', '.wasm': 'application/wasm', '.gz': 'application/gzip' };
function serve() {
  const srv = http.createServer((req, res) => {
    let u = decodeURIComponent(req.url.split('?')[0]);
    let f = u.startsWith('/__lang/') ? path.join(DIR, 'lang', path.basename(u)) : path.join(ROOT, u);
    if (!f.startsWith(u.startsWith('/__lang/') ? path.join(DIR, 'lang') : ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
    fs.createReadStream(f).pipe(res);
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv)));
}
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; };
const pad = (s, n, right) => { s = String(s); return right ? s.padEnd(n) : s.padStart(n); };

(async () => {
  const { cases } = require('./cases');
  if (opt('list')) { console.log(cases.map((c) => c.id).join('\n')); return; }
  const puppeteer = loadPuppeteer();
  const { generate, OUT } = require('./gen');
  const { score } = require('./score');
  const only = opt('only') ? String(opt('only')).split(',') : null;
  await ensureLangs(['eng', 'spa', 'fra', 'deu']);
  const srv = await serve();
  const origin = 'http://127.0.0.1:' + srv.address().port;
  const browser = await puppeteer.launch({
    executablePath: chromePath(), headless: true, userDataDir: path.join(DIR, 'profile'),
    args: ['--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--no-first-run', '--hide-scrollbars']
  });
  const results = [];
  try {
    const made = await generate(browser, { regen: !!opt('regen'), only });
    if (made.length) console.log('generated: ' + made.join('\n           '));
    const page = await browser.newPage();
    page.on('pageerror', (e) => console.log('[page error]', String(e).slice(0, 300)));
    page.on('console', (m) => { if (m.type() === 'error') console.log('[console]', m.text().slice(0, 300)); });
    await page.goto(`${origin}/tests/ocr/harness.html?js=${encodeURIComponent(JS)}&cores=${CORES}`);
    await page.waitForFunction('typeof window.ocr === "function" && typeof Tesseract !== "undefined" && typeof runOcr === "function"', { timeout: 15000 });
    const info = await page.evaluate(() => ({ pool: typeof POOL_SIZE !== 'undefined' ? POOL_SIZE : '?', jobs: typeof MAX_JOBS !== 'undefined' ? MAX_JOBS : '?', cores: navigator.hardwareConcurrency }));
    console.log(`offscreen: ${JS}   cores=${info.cores} pool=${info.pool} jobs=${info.jobs}   chrome: ${path.basename(chromePath())}   warm reps=${REPS}`);

    const files = fs.readdirSync(OUT).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(OUT, f), 'utf8')));
    const order = { eng: 0, spa: 1, fra: 2, deu: 3 };
    const list = files.filter((t) => !only || only.includes(t.id)).sort((a, b) => (order[a.lang] - order[b.lang]) || cases.findIndex((c) => c.id === a.id) - cases.findIndex((c) => c.id === b.id));
    let lastLang = null, bust = 1;
    for (const t of list) {
      const first = t.lang !== lastLang; lastLang = t.lang;
      const run = async () => page.evaluate((id, lang, b) => window.ocr(id, lang, { bust: b }), t.id, t.lang, bust++);
      const r0 = await run(); // cold for the first image of a language (workers + wasm + model), later ones are already warm
      const warms = [];
      let last = r0;
      for (let i = 0; i < REPS; i++) { last = await run(); warms.push(last); }
      const hit = await page.evaluate((id, lang) => window.ocr(id, lang), t.id, t.lang); // identical bytes -> cache
      const hit2 = await page.evaluate((id, lang) => window.ocr(id, lang), t.id, t.lang);
      if (!last.reply || !last.reply.ok) { console.log(`!! ${t.id}: ${JSON.stringify(last.reply).slice(0, 300)}`); results.push({ id: t.id, error: true }); continue; }
      const paras = last.reply.paragraphs;
      const s = score(t.truth, paras, t.maxChars);
      const cpu = last.prof.tiles.reduce((a, x) => a + x.rec, 0);
      const row = { id: t.id, lang: t.lang, size: last.size, first, cold: first ? r0.wall : null, warm: med(warms.map((w) => w.wall)), warmMin: Math.min(...warms.map((w) => w.wall)), cpu, tiles: last.reply.tiles, scaled: last.reply.scaled, pitch: last.reply.pitch, cacheHit: hit2.wall, fallback: last.prof.fallback, prof: last.prof, s, paras, desc: t.desc, truth: t.truth };
      results.push(row);
      if (opt('prof')) {
        const p = last.prof;
        console.log(`  [${t.id}] decode ${(p.t.decode || 0).toFixed(0)} analyze ${(p.t.analyze || 0).toFixed(0)} read ${(p.t.read || 0).toFixed(0)} build ${(p.t.build || 0).toFixed(0)}  wall ${last.wall.toFixed(0)} cpu(rec) ${cpu.toFixed(0)}${p.fallback ? '  FALLBACK PASS' : ''}`);
        for (const x of p.tiles) console.log(`      tile#${x.ti} ${x.w}x${x.h} f=${x.f} psm=${x.psm}  render ${x.render.toFixed(0)} wait ${x.wait.toFixed(0)} rec ${x.rec.toFixed(0)}`);
      }
      if (opt('text')) { console.log(`--- ${t.id}: ${t.desc}`); paras.forEach((p, i) => console.log(`  ${i} [${p.role} c${p.confidence} l${p.lines}] ${p.text.length > 160 ? p.text.slice(0, 157) + '...' : p.text}`)); }
      if (opt('bad') && s.bad.length) { console.log(`--- ${t.id} structure errors:`); for (const b of s.bad) console.log('   ', JSON.stringify(b), b.e != null && !Array.isArray(b.e) ? '  :: ' + s.expTexts[b.e].slice(0, 60) : ''); }
    }
    // table
    console.log('\n' + [pad('case', 15, 1), pad('size', 10), pad('cold', 6), pad('warm', 6), pad('cpu', 6), pad('tiles', 5), pad('f', 5), pad('acc%', 6), pad('para ok', 8), pad('split', 5), pad('merge', 5), pad('miss', 4), pad('roles', 6), pad('!role', 5), pad('maxLen', 6), pad('hit', 4)].join(' '));
    let sumWarm = 0, accW = 0, accN = 0, okT = 0, expT = 0, spl = 0, mer = 0, mis = 0;
    for (const r of results) {
      if (r.error) { console.log(pad(r.id, 15, 1) + '  ERROR'); continue; }
      const s = r.s;
      console.log([pad(r.id, 15, 1), pad(r.size.join('x'), 10), pad(r.cold == null ? '' : Math.round(r.cold), 6), pad(Math.round(r.warm), 6), pad(Math.round(r.cpu), 6), pad(r.tiles + (r.fallback ? '*' : ''), 5), pad(r.scaled, 5),
        pad((s.acc * 100).toFixed(1), 6), pad(`${s.ok}/${s.expN}`, 8), pad(s.splits, 5), pad(s.merges, 5), pad(s.missing, 4), pad(s.roleTot ? `${s.roleOk}/${s.roleTot}` : '-', 6), pad(s.falseRole, 5), pad(s.maxLen + (s.giant ? '!' : ''), 6), pad(Math.round(r.cacheHit), 4)].join(' '));
      sumWarm += r.warm; const w = s.expTexts.join('').length; accW += s.acc * w; accN += w; okT += s.ok; expT += s.expN; spl += s.splits; mer += s.merges; mis += s.missing;
    }
    console.log(`TOTAL warm ${Math.round(sumWarm)} ms   weighted acc ${(100 * accW / accN).toFixed(2)}%   paragraphs exact ${okT}/${expT}   splits ${spl}  merges ${mer}  missing ${mis}`);
    console.log('(cold = first image of a language incl. worker start; warm = median of ' + REPS + ' cache-busted runs; cpu = summed worker recognise time; * = needed the sparse fallback pass; hit = result-cache reply)');
    if (opt('json')) fs.writeFileSync(String(opt('json')), JSON.stringify(results.map((r) => ({ ...r, truth: undefined })), null, 1));
  } finally { await browser.close(); srv.close(); }
})().catch((e) => { console.error(e); process.exit(1); });
