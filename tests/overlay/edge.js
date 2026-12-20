// Dev-only: lifecycle edge cases of content.js with a fake translator (prefix = target language, 300 ms latency):
// rapid toggles, SPA navigation mid-flight, target change mid-flight, extension reload (orphan), already-target-language text.
const fs = require('fs'), path = require('path');
const { launch, newPage } = require('./cdp');
const root = path.join(__dirname, '..', '..');

const STUB = `
(() => {
  const S = window.__S = { reqs: [], delay: 300, settings: { target: 'en', source: 'auto', pageText: true, imageOcr: false, hoverOriginal: true, persistCache: false, autoSites: [] }, dead: false };
  const tag = (t) => t.replace(/(<a i="\\d+">)/g, '$1[' + S.settings.target + ']');
  const handlers = {
    'frame-init': async () => ({ active: false }), state: async () => ({ ok: true }),
    translate: async (m) => { S.reqs.push(m.tl + ':' + m.texts.length); await new Promise((r) => setTimeout(r, S.delay)); return { ok: true, translations: m.mode === 'html' ? m.texts.map(tag) : m.texts.map((t) => '[' + m.tl + ']' + t), detected: 'es' }; }
  };
  let onMsg = null, onChanged = null;
  const rt = {
    id: 'stub', lastError: undefined,
    sendMessage(msg, cb) {
      if (S.dead) { rt.lastError = { message: 'Extension context invalidated.' }; rt.id = undefined; setTimeout(() => { cb && cb(undefined); }, 0); return; }
      const h = handlers[msg.type]; Promise.resolve(h ? h(msg) : { ok: true }).then((r) => setTimeout(() => cb && cb(r), 0));
    },
    onMessage: { addListener(fn) { onMsg = fn; } }
  };
  window.chrome = {
    runtime: rt,
    storage: { local: { get: async () => ({ settings: S.settings }) }, session: { get: async () => ({}), set: async () => {} }, onChanged: { addListener(fn) { onChanged = fn; } } },
    i18n: { detectLanguage(t, cb) { cb({ languages: [{ language: /\\b(the|and|is)\\b/i.test(t) ? 'en' : 'es', percentage: 95 }], isReliable: true }); } }
  };
  window.__send = (m) => new Promise((res) => onMsg(m, {}, res));
  window.__setTarget = (t) => { const old = S.settings; S.settings = { ...old, target: t }; onChanged({ settings: { newValue: S.settings } }, 'local'); };
})();
`;

const pageHtml = `<!doctype html><meta charset="utf-8"><body style="font:16px sans-serif">
<p id="a">Primer párrafo de la página, con bastante texto para traducir hoy.</p>
<p id="b">Segundo párrafo que también debe traducirse sin problemas.</p>
<p id="c">This paragraph is already written in English and has plenty of words in it.</p>
<script src="file:///${root.replace(/\\/g, '/')}/langs.js"></script><script src="file:///${root.replace(/\\/g, '/')}/content.js"></script></body>`;

const txt = (page, id) => page.eval(`document.getElementById(${JSON.stringify(id)}).textContent`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
const check = (name, ok, extra) => { if (!ok) fails++; console.log((ok ? 'ok   ' : 'FAIL ') + name + (extra ? '  ' + extra : '')); };

(async () => {
  const br = await launch(9336);
  try {
    const open = async () => {
      const page = await newPage(9336);
      await page.send('Page.addScriptToEvaluateOnNewDocument', { source: STUB });
      const file = path.join(__dirname, '.out', 'edge.html');
      fs.writeFileSync(file, pageHtml);
      const loaded = new Promise((r) => page.on('Page.loadEventFired', r));
      await page.send('Page.navigate', { url: 'file:///' + file.replace(/\\/g, '/') });
      await loaded; await sleep(200);
      return page;
    };

    // 1. rapid toggles
    let page = await open();
    const orig = await txt(page, 'a');
    await page.eval(`(async () => { __send({ type: 'start' }); __send({ type: 'stop' }); __send({ type: 'start' }); __send({ type: 'stop' }); })()`);
    await sleep(1200);
    check('start,stop,start,stop -> page untouched', (await txt(page, 'a')) === orig, await txt(page, 'a'));
    await page.eval(`(async () => { __send({ type: 'start' }); __send({ type: 'stop' }); __send({ type: 'start' }); })()`);
    await sleep(1200);
    check('start,stop,start -> translated', (await txt(page, 'a')).startsWith('[en]'), await txt(page, 'a'));
    check('English paragraph not requested/changed', (await txt(page, 'c')).startsWith('This paragraph'), await txt(page, 'c'));
    // 2. target change mid-flight
    await page.eval(`__send({ type: 'stop' }).then(() => 1)`); await sleep(200);
    await page.eval(`window.__S.reqs.length = 0; __send({ type: 'start' }).then(() => 1)`);
    await sleep(120);               // request is in flight (300 ms latency)
    await page.eval(`__setTarget('de')`);
    await sleep(1400);
    const a = await txt(page, 'a');
    check('target change mid-flight -> only the new language lands', a.startsWith('[de]') && !a.includes('[en]'), a);
    // 3. SPA navigation mid-flight
    await page.eval(`__send({ type: 'stop' }).then(() => 1)`); await sleep(200);
    await page.eval(`__send({ type: 'start' }).then(() => 1)`); await sleep(100);
    await page.eval(`history.pushState({}, '', '?p=2'); document.getElementById('a').textContent = 'Texto nuevo de la segunda página, totalmente distinto del primero.'; 1`);
    await sleep(1800);
    const a2 = await txt(page, 'a');
    check('SPA navigation: new text translated', a2.startsWith('[de]') && a2.includes('Texto nuevo'), a2);
    // 4. stop restores everything
    await page.eval(`__send({ type: 'stop' }).then(() => 1)`); await sleep(300);
    check('stop restores the (new) original text', (await txt(page, 'a')) === 'Texto nuevo de la segunda página, totalmente distinto del primero.', await txt(page, 'a'));
    // 5. orphan: extension reloaded while translating
    await page.eval(`__send({ type: 'start' }).then(() => 1)`); await sleep(1200);
    const before = (await txt(page, 'b'));
    await page.eval(`window.__S.dead = true; document.getElementById('b').textContent = 'Texto que llega después de la recarga de la extensión.'; 1`);
    await sleep(1500);
    const b = await txt(page, 'b');
    check('orphaned script goes quiet (no exceptions, page restored/untouched)', !b.startsWith('[') , 'was ' + before.slice(0, 30) + ' now ' + b.slice(0, 40));
    await page.close();
  } finally { br.close(); }
  console.log(fails ? fails + ' FAILED' : 'all edge checks passed');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
