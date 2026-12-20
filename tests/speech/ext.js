// Dev-only: end-to-end check of the NEURAL voice in the real, packed-as-is extension, loaded into Chromium for Testing.
//   npm i playwright-core && npx playwright-core install chromium     (in any scratch folder; then)
//   PLAYWRIGHT_CORE=<that folder>/node_modules/playwright-core node tests/speech/ext.js
// (branded Chrome ignores --load-extension, Chromium for Testing does not). Needs a GPU with WebGPU and, the first time, ~330 MB of
// download (kept in the profile folder). Two edits are made in a COPY only: the overlay's shadow root is opened and a probe of the
// audio clock is published on <html data-ctx>, so the test can see what the page is doing.
const fs = require('fs'), path = require('path'), http = require('http');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');

const root = path.join(__dirname, '..', '..');
const copy = 'D:/tmp/ext-test', profile = process.env.STT_PROFILE || 'D:/tmp/pw/profile', shots = 'D:/tmp/speech-shots';
fs.mkdirSync(shots, { recursive: true });
fs.rmSync(copy, { recursive: true, force: true });
const SKIP = new Set(['tests', 'docs', '.github', 'dist', 'node_modules', '.git', 'scripts']);
(function cp(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (SKIP.has(e.name) && src === root) continue;
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (e.isDirectory()) cp(s, d); else fs.copyFileSync(s, d);
  }
})(root, copy);
const must = (s, a, b) => { if (!s.includes(a)) throw new Error('patch target missing: ' + a); return s.replace(a, b); };
let cs = fs.readFileSync(path.join(copy, 'content.js'), 'utf8');
cs = must(cs, "mode: 'closed'", "mode: 'open'");
cs = must(cs, "if (!audioCtx || audioCtx.state === 'closed') audioCtx = new AudioContext({ sampleRate: 24000 }); return audioCtx; },",
  "if (!audioCtx || audioCtx.state === 'closed') { audioCtx = new AudioContext({ sampleRate: 24000 }); const c = audioCtx; setInterval(() => document.documentElement.setAttribute('data-ctx', c.state + ':' + c.currentTime.toFixed(2)), 100); } return audioCtx; },");
fs.writeFileSync(path.join(copy, 'content.js'), cs);
let sp = fs.readFileSync(path.join(copy, 'speech.js'), 'utf8');
sp = must(sp, "src.onended = () => fin('end');", "src.onended = () => { try { document.documentElement.dataset.sttLog = (document.documentElement.dataset.sttLog || '') + 'e' + Date.now() + ','; } catch (e) { /* probe only */ } fin('end'); };");
sp = must(sp, "        src.start();\n", "        src.start();\n        try { document.documentElement.dataset.sttLog = (document.documentElement.dataset.sttLog || '') + 's' + Date.now() + ','; } catch (e) { /* probe only */ }\n");
fs.writeFileSync(path.join(copy, 'speech.js'), sp);

const exeDir = 'C:/Users/arman/AppData/Local/ms-playwright';
const exe = path.join(exeDir, fs.readdirSync(exeDir).filter((d) => /^chromium-\d+$/.test(d)).sort().pop(), 'chrome-win64', 'chrome.exe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0, passed = 0;
const check = (c, name, d) => { if (c) { passed++; console.log('  ok    ' + name); } else { fails++; console.log('  FAIL  ' + name + (d !== undefined ? '\n        ' + JSON.stringify(d) : '')); } };
async function until(fn, ms, what) { const t0 = Date.now(); for (;;) { let v; try { v = await fn(); } catch (e) { v = false; } if (v) return v; if (Date.now() - t0 > ms) throw new Error('timed out: ' + what); await sleep(100); } }

const PAGE = `<!doctype html><meta charset="utf-8"><title>Article</title><style>body{font:19px/1.6 Georgia,serif;max-width:640px;margin:30px auto}</style>
<h1>The Power of Persuasion</h1>
<p>Contrast is well established in the field of psychophysics and applies to all types of perception, not just weight. If we are talking to an attractive woman at a cocktail party, the second woman will seem less attractive to us.</p>
<p>"Where are you going so early?" he asked. "To the city," she answered, "I have to see my sister." It was only the beginning of a very long day.</p>
<p>The clever use of perceptual contrast is not limited to clothing merchants. I came across a technique that used the principle in a very different way, and the results were remarkable.</p>`;
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(PAGE); }).listen(9477);

(async () => {
  const ctx = await chromium.launchPersistentContext(profile, { executablePath: exe, headless: false, viewport: { width: 1000, height: 700 },
    args: ['--headless=new', '--disable-extensions-except=' + copy, '--load-extension=' + copy, '--enable-unsafe-webgpu', '--mute-audio', '--no-first-run'] });
  try {
    const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker', { timeout: 20000 });
    const extId = sw.url().split('/')[2];
    const tts = (m) => sw.evaluate((x) => ttsCall(x), m);
    console.log('the real extension is loaded (' + extId + ')');
    const cmds = await sw.evaluate(() => chrome.commands.getAll().then((c) => c.map((x) => x.name + '=' + (x.shortcut || '-'))));
    check(cmds.some((c) => c.startsWith('read-aloud=')), 'the read-aloud command is registered', cmds);

    // the model (downloaded once; cached in the profile)
    let st = await tts({ type: 'tts-status' });
    console.log('(model cached: ' + st.cached + ', gpu: ' + st.gpu + ')');
    check(st.gpu, 'WebGPU is available inside the extension');
    await tts({ type: 'tts-load' });
    const t0 = Date.now();
    st = await until(async () => { const s = await tts({ type: 'tts-status' }); if (!until.last || Date.now() - until.last > 5000) { until.last = Date.now(); console.log('        ' + Math.round((Date.now() - t0) / 1000) + 's ' + s.state + ' ' + s.progress + '%'); } return s.state === 'ready' || s.state === 'error' ? s : false; }, 600000, 'the voice model');
    check(st.state === 'ready', 'the neural voice starts inside the extension (offscreen page, real security policy)', st);
    const s1 = await tts({ type: 'tts-synth', text: 'Contrast is well established in the field of psychophysics.', voice: 'af_heart', speed: 1 });
    const pcm = Buffer.from(s1.pcm || '', 'base64'), secs = pcm.length / 2 / (s1.sr || 24000);
    check(s1.ok && secs > 2 && secs < 8, 'a sentence is synthesised to real audio (' + secs.toFixed(1) + ' s)', s1.error);

    // settings: switch the neural engine on, as the popup does
    await sw.evaluate(() => chrome.storage.local.set({ settings: { ...STT.DEFAULTS, engine: 'neural', neuralVoice: 'af_heart', pageText: false, imageOcr: false } }));

    const page = await ctx.newPage();
    await page.goto('http://127.0.0.1:9477/');
    await page.mouse.click(500, 650); // a real click: the browser lets the page make sound after it
    await sleep(800);
    const tabId = await sw.evaluate(async () => (await chrome.tabs.query({ url: 'http://127.0.0.1:9477/*' }))[0].id);
    const read = () => sw.evaluate((id) => tabAction(id, 'read'), tabId); // what Alt+R does
    const label = () => page.evaluate(() => { const h = document.getElementById('__stt_host__'); const l = h && h.shadowRoot && h.shadowRoot.querySelector('.player .lbl'); return l ? l.textContent : null; });
    const clock = async () => { const a = await page.evaluate(() => document.documentElement.getAttribute('data-ctx') || ''); const m = a.match(/^(\w+):([\d.]+)$/); return m ? { state: m[1], t: +m[2] } : null; };

    await read();
    await until(label, 15000, 'player');
    await until(async () => { const c = await clock(); return c && c.state === 'running' && c.t > 0.5; }, 60000, 'audio playing');
    check(true, 'Alt+R starts reading with the neural voice and the audio clock runs');
    await page.screenshot({ path: path.join(shots, '7-neural-reading.png') });
    const lbl1 = await label();
    check(/Contrast|Power/.test(lbl1 || ''), 'the player shows the sentence being read', lbl1);
    check((await page.evaluate(() => document.getElementById('__stt_host__').shadowRoot.querySelectorAll('.rd i').length)) > 0, 'and it is highlighted on the page');

    // keeps going from sentence to sentence without stopping
    const seen = new Set([lbl1]);
    const tEnd = Date.now() + 45000;
    let maxGap = 0, lastT = (await clock()).t, lastMove = Date.now();
    while (Date.now() < tEnd && seen.size < 5) {
      const l = await label(); if (l) seen.add(l);
      const c = await clock();
      if (c && c.t > lastT + 0.05) { lastT = c.t; lastMove = Date.now(); }
      maxGap = Math.max(maxGap, Date.now() - lastMove);
      await sleep(120);
    }
    check(seen.size >= 4, 'it reads on from sentence to sentence (' + seen.size + ' sentences seen)', [...seen]);
    void maxGap;
    const log = (await page.evaluate(() => document.documentElement.dataset.sttLog || '')).split(',').filter(Boolean).map((x) => ({ k: x[0], t: +x.slice(1) }));
    const gaps = [];
    for (let i = 1; i < log.length; i++) if (log[i].k === 's' && log[i - 1].k === 'e') gaps.push(log[i].t - log[i - 1].t);
    gaps.sort((a, b) => a - b);
    console.log('        silence between sentences (ms): ' + JSON.stringify(gaps));
    check(gaps.length >= 3 && gaps.filter((g) => g < 30).length >= 1 && gaps[gaps.length - 1] < 300, 'sentences join without a gap (' + gaps.filter((g) => g < 30).length + ' of ' + gaps.length + ' under 30 ms) and the breath at a new paragraph is short (longest ' + gaps[gaps.length - 1] + ' ms)');

    // pause / resume: the clock freezes and carries on from the same moment
    await read();
    await until(async () => (await label()) === 'Paused', 4000, 'paused');
    await until(async () => (await clock() || {}).state === 'suspended', 3000, 'clock suspended'); await sleep(250);
    const c1 = await clock(); await sleep(700); const c2 = await clock();
    check(c2.state === 'suspended' && Math.abs(c2.t - c1.t) < 0.05, 'pause freezes the audio at the exact moment', { c1, c2 });
    await read();
    await until(async () => { const c = await clock(); return c && c.state === 'running' && c.t > c2.t + 0.3; }, 5000, 'resumed');
    check(true, 'resume carries on from where it was frozen');

    // stop, then read again: continues where it left off (position remembered) with the neural voice
    const lblStop = await label();
    await page.evaluate(() => document.getElementById('__stt_host__').shadowRoot.querySelector('.player .btn[aria-label^="Stop reading"]').click());
    await until(async () => !(await label()), 3000, 'player closed');
    await sleep(300);
    await read();
    await until(label, 10000, 'player again');
    await until(async () => { const c = await clock(); return c && c.state === 'running'; }, 60000, 'audio after re-read');
    await sleep(600);
    check((await label()) !== null, 'reading again works after stopping');
    await page.evaluate(() => document.getElementById('__stt_host__').shadowRoot.querySelector('.player .btn[aria-label^="Stop reading"]').click());
    void lblStop;

    // the popup
    const pop = await ctx.newPage();
    await pop.setViewportSize({ width: 380, height: 900 });
    await pop.goto('chrome-extension://' + extId + '/popup.html');
    await sleep(1500);
    await pop.evaluate(() => { document.getElementById('settingsBox').open = true; });
    await sleep(2500);
    const ui = await pop.evaluate(() => ({ engine: document.getElementById('engine').value, voiceHidden: document.getElementById('neuralBox').hidden, help: document.getElementById('engineHelp').textContent, drop: !document.getElementById('neuralDrop').hidden, getHidden: document.getElementById('neuralGet').hidden }));
    check(ui.engine === 'neural' && !ui.voiceHidden && ui.drop && ui.getHidden, 'the popup shows the neural voice as active, with its voices and a Remove button', ui);
    await pop.screenshot({ path: path.join(shots, '8-popup-neural.png'), fullPage: true });
  } catch (e) {
    fails++; console.log('  FAIL  ' + ((e && e.stack) || e));
  }
  await ctx.close(); srv.close();
  console.log(`\n${fails ? 'FAILED' : 'PASSED'}: ${passed} passed, ${fails} failed   (screenshots: ${shots})`);
  process.exit(fails ? 1 : 0);
})();
