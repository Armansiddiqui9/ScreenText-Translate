// Dev-only: content.js on a huge page (many blocks, one giant block, constantly mutating DOM). Translation is a local fake ("T:" prefix).
const fs = require('fs'), path = require('path');
const { launch, newPage } = require('./cdp');
const root = path.join(__dirname, '..', '..');

const STUB = `
(() => {
  const S = window.__S = { reqs: 0, chars: 0, settings: { target: 'en', source: 'es', pageText: true, imageOcr: false, hoverOriginal: false, persistCache: false, autoSites: [] } };
  const handlers = {
    'frame-init': async () => ({ active: false }), state: async () => ({ ok: true }),
    translate: async (m) => { S.reqs++; S.chars += m.texts.reduce((a, t) => a + t.length, 0); return { ok: true, translations: m.texts.map((t) => t.replace(/(<a i="\\d+">)/g, '$1T:')), detected: 'es' }; }
  };
  let onMsg = null;
  window.chrome = {
    runtime: { id: 'stub', lastError: undefined, sendMessage(msg, cb) { const h = handlers[msg.type]; Promise.resolve(h ? h(msg) : { ok: true }).then((r) => setTimeout(() => cb && cb(r), 0)); }, onMessage: { addListener(fn) { onMsg = fn; } } },
    storage: { local: { get: async () => ({ settings: S.settings }) }, session: { get: async () => ({}), set: async () => {} }, onChanged: { addListener() {} } },
    i18n: { detectLanguage(t, cb) { cb({ languages: [{ language: 'es', percentage: 100 }] }); } }
  };
  window.__send = (m) => new Promise((res) => onMsg(m, {}, res));
  window.__long = []; try { new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__long.push(Math.round(e.duration)))).observe({ entryTypes: ['longtask'] }); } catch (e) {}
})();
`;

(async () => {
  const br = await launch(9335);
  const page = await newPage(9335);
  try {
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: STUB });
    const parts = [];
    for (let i = 0; i < 6000; i++) parts.push(`<p>Párrafo número ${i} con un poco de <b>texto</b> para traducir.</p>`);
    let giant = '<div id="giant">';
    for (let i = 0; i < 6000; i++) giant += `<span>Fragmento ${i} </span>`;
    giant += '</div>';
    const file = path.join(__dirname, '.out', 'stress.html');
    fs.writeFileSync(file, `<!doctype html><meta charset="utf-8"><body style="font:14px sans-serif;width:600px">${giant}<div id="feed">${parts.join('')}</div><div id="tick"></div>
<script src="file:///${root.replace(/\\/g, '/')}/langs.js"></script><script src="file:///${root.replace(/\\/g, '/')}/content.js"></script>
<script>setInterval(() => { const d = document.getElementById('tick'); d.textContent = 'Reloj ' + Date.now(); }, 500);</script></body>`);
    const loaded = new Promise((r) => page.on('Page.loadEventFired', r));
    await page.send('Page.navigate', { url: 'file:///' + file.replace(/\\/g, '/') });
    await loaded;
    await page.eval(`window.__send({ type: 'start' }).then(() => 1)`);
    const t0 = Date.now();
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 500));
      const done = await page.eval(`document.querySelectorAll('#feed p').length && [...document.querySelectorAll('#feed p, #giant span')].filter((e) => e.textContent.includes('T:')).length`);
      if (i % 4 === 0) console.log(((Date.now() - t0) / 1000).toFixed(1) + 's translated elements:', done, 'reqs', await page.eval('window.__S.reqs'));
      if (i > 12 && done > 0 && i % 4 === 3) break;
    }
    const lt = await page.eval('window.__long');
    console.log('long tasks (ms):', JSON.stringify(lt), ' max', Math.max(0, ...lt));
    // scroll to the middle of the feed: it should be translated soon after
    await page.eval(`document.getElementById('feed').children[3000].scrollIntoView(); 1`);
    await new Promise((r) => setTimeout(r, 1500));
    console.log('after scroll mid-feed, translated?', await page.eval(`document.getElementById('feed').children[3000].textContent`));
    console.log('requests', await page.eval('window.__S.reqs'), 'chars', await page.eval('window.__S.chars'));
    const lt2 = await page.eval('window.__long');
    console.log('long tasks total', lt2.length, 'max', Math.max(0, ...lt2));
  } finally { await page.close(); br.close(); }
})().catch((e) => { console.error(e); process.exit(1); });
