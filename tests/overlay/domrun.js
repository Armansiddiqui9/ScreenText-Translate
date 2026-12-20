// Dev-only: page-text (DOM) mode end to end. The REAL content.js runs in headless Chrome; its translate requests are answered by the
// REAL background.js translation code (node) talking to the real Google endpoint.   node domrun.js [target]
const fs = require('fs'), path = require('path');
const { launch, newPage } = require('./cdp');
const { load } = require('./bgharness');
const root = path.join(__dirname, '..', '..');
const target = process.argv[2] || 'en';
const x = load();

const STUB = `
(() => {
  const S = window.__S = { reqs: [], settings: { target: ${JSON.stringify(target)}, source: 'auto', pageText: true, imageOcr: false, hoverOriginal: true, persistCache: false, autoSites: [] } };
  let seq = 0; const waits = new Map();
  window.__resolve = (id, r) => { const w = waits.get(id); waits.delete(id); w(r); };
  const W = { en: 'the and is of to in that it for with as was on are this but not you here', es: 'el la los las de que y en un una es por con para no se su al lo como más pero' };
  const detect = (t, cb) => {
    const ws = t.toLowerCase().split(/[^\\p{L}]+/u);
    const sc = Object.entries(W).map(([l, s]) => [l, ws.filter((w) => new Set(s.split(' ')).has(w)).length]).sort((a, b) => b[1] - a[1]);
    cb({ isReliable: sc[0][1] >= 3, languages: [{ language: sc[0][0], percentage: sc[0][1] > sc[1][1] ? 95 : 50 }] });
  };
  const handlers = {
    'frame-init': async () => ({ active: false }), state: async () => ({ ok: true }), 'ocr-prewarm': async () => ({ ok: true }),
    translate: (m) => new Promise((res) => { const id = ++seq; waits.set(id, res); S.reqs.push({ n: m.texts.length, mode: m.mode, first: m.texts[0].slice(0, 60) }); window.__nodeTranslate(JSON.stringify({ id, m })); })
  };
  let onMsg = null;
  window.chrome = {
    runtime: { id: 'stub', lastError: undefined, sendMessage(msg, cb) { const h = handlers[msg.type]; Promise.resolve(h ? h(msg) : { ok: true }).then((r) => setTimeout(() => cb && cb(r), 0)); }, onMessage: { addListener(fn) { onMsg = fn; } } },
    storage: { local: { get: async () => ({ settings: S.settings }) }, session: { get: async () => ({}), set: async () => {} }, onChanged: { addListener() {} } },
    i18n: { detectLanguage: detect }
  };
  window.__send = (m) => new Promise((res) => onMsg(m, {}, res));
})();
`;

const BODY = `
<h1>Capítulo segundo: la espera</h1>
<p id="d1">— ¿Dónde vas? —preguntó él.</p>
<p id="d2">— A casa —respondió ella.</p>
<p id="d3">«No lo sé», dijo <b>Pedro</b>, mirando <a href="#">el mapa</a> con calma.</p>
<p id="d4">"Casa inteligente" es un <em>término</em> de moda, pero <i>nadie</i> sabe qué significa.</p>
<p id="i1">Hola <i>amigo</i>, <b>bienvenido</b> a nuestra casa; <u>siéntete</u> como en la tuya.</p>
<p id="i2">Visita <a href="#">https://www.ejemplo.com/ruta/pagina</a> o escribe a <a href="#">juan.perez@ejemplo.com</a> para más información.</p>
<p id="i3">Primera línea del poema<br>segunda línea del poema<br>tercera línea del poema</p>
<p id="i4">Tom &amp; Jerry &lt;son&gt; amigos &amp; vecinos desde hace "muchos" años.</p>
<p id="i5">El precio es <span translate="no">$1,299.99</span> hasta el <b>15/03/2024</b>, con IVA incluido.</p>
<ul><li id="l1">Comprar pan y leche</li><li id="l2">Llamar a la abuela</li></ul>
<p id="e1" contenteditable="true">Texto editable que no se debe tocar</p>
<input id="in1" placeholder="Buscar en la página" value="valor de entrada">
<textarea id="ta1">Texto dentro de un área de texto</textarea>
<svg width="300" height="60"><text id="s1" x="10" y="20">Enero</text><text id="s2" x="10" y="40">Febrero y marzo</text></svg>
<p id="en1">This paragraph is already written in English, so nothing needs to be requested for it at all.</p>
<p id="long1">${'Esta es una frase bastante larga que se repite muchas veces para comprobar el rendimiento. '.repeat(12)}</p>
`;

(async () => {
  const br = await launch(9334);
  const page = await newPage(9334);
  try {
    await page.send('Runtime.addBinding', { name: '__nodeTranslate' });
    page.on('Runtime.bindingCalled', async (ev) => {
      if (ev.name !== '__nodeTranslate') return;
      const { id, m } = JSON.parse(ev.payload);
      const r = await x.translateTexts(m.texts, m.sl || 'auto', m.tl, m.mode, m.priority);
      await page.eval(`window.__resolve(${id}, ${JSON.stringify(r)})`);
    });
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: STUB });
    const file = path.join(__dirname, '.out', 'dom.html');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `<!doctype html><meta charset="utf-8"><title>Prueba</title><body style="font:16px sans-serif;width:700px;margin:20px">${BODY}
<script src="file:///${root.replace(/\\/g, '/')}/langs.js"></script><script src="file:///${root.replace(/\\/g, '/')}/content.js"></script></body>`);
    const loaded = new Promise((r) => page.on('Page.loadEventFired', r));
    await page.send('Page.navigate', { url: 'file:///' + file.replace(/\\/g, '/') });
    await loaded;
    const orig = await page.eval(`(() => { const o = {}; document.querySelectorAll('[id]').forEach((e) => { o[e.id] = e.innerHTML; }); return o; })()`);
    await page.eval(`window.__send({ type: 'start' }).then(() => 1)`);
    const t0 = Date.now();
    let prev = '';
    for (let i = 0; i < 80; i++) {
      await new Promise((r) => setTimeout(r, 250));
      const cur = await page.eval(`document.body.innerText`);
      if (cur === prev && Date.now() - t0 > 2500) break;
      prev = cur;
    }
    const after = await page.eval(`(() => { const o = {}; document.querySelectorAll('[id]').forEach((e) => { o[e.id] = e.id === 'in1' ? e.placeholder + ' | ' + e.value : e.id === 'ta1' ? e.value : e.innerHTML; }); o.title = document.title; o.reqs = window.__S.reqs; return o; })()`);
    console.log('target', target, '  time', Date.now() - t0, 'ms');
    for (const k of Object.keys(orig)) { if (k === 'long1') continue; console.log(k.padEnd(5), orig[k].slice(0, 110), '\n     =>', String(after[k]).slice(0, 230)); }
    console.log('title =>', after.title);
    console.log('long1 =>', after.long1.slice(0, 120), '...', after.long1.length);
    console.log('requests', JSON.stringify(after.reqs));
    await page.shot(path.join('D:/tmp/overlay-shots', 'dom-' + target + '.png'));
    // restore on stop
    await page.eval(`window.__send({ type: 'stop' }).then(() => 1)`);
    await new Promise((r) => setTimeout(r, 400));
    const back = await page.eval(`(() => { const o = {}; document.querySelectorAll('[id]').forEach((e) => { o[e.id] = e.innerHTML; }); return o; })()`);
    const diff = Object.keys(orig).filter((k) => orig[k] !== back[k] && !['in1', 'ta1'].includes(k));
    console.log('restored identical:', diff.length ? 'NO ' + diff.join(',') : 'yes');
  } finally { await page.close(); br.close(); }
})().catch((e) => { console.error(e); process.exit(1); });
