// Dev-only overlay harness.  node run.js [scenario|all] [dpr,dpr,...] [--cssw=NNN] [--tag=name]
// Loads langs.js + a copy of content.js (shadow root 'closed' -> 'open' in the COPY only) on a test page in headless Chrome with a
// stubbed chrome.* API whose OCR/translate/capture answers come from scenarios.js, then screenshots + measures the overlay.
const fs = require('fs'), path = require('path');
const { launch, newPage } = require('./cdp');
const root = path.join(__dirname, '..', '..');
const out = 'D:/tmp/overlay-shots';
fs.mkdirSync(out, { recursive: true });
fs.mkdirSync(path.join(__dirname, '.out'), { recursive: true });

const args = process.argv.slice(2);
const flag = (n, d) => { const a = args.find((x) => x.startsWith('--' + n + '=')); return a ? a.split('=')[1] : d; };
const pos = args.filter((a) => !a.startsWith('--'));
const scenarios = !pos[0] || pos[0] === 'all' ? ['spread', 'dark', 'tiny', 'extreme', 'scaled'] : pos[0].split(',');
const dprs = (pos[1] || '1').split(',').map(Number);
const tag = flag('tag', '');
const real = args.includes('--real');
const bgx = real ? require('./bgharness').load() : null;
const target = flag('tl', 'en');

const STUB = `
(() => {
  const S = window.__S = { sc: null, shot: null, log: [], seq: 0, waits: new Map(), real: false, settings: { target: '${target}', source: 'es', pageText: false, imageOcr: true, ocrLang: 'spa', hoverOriginal: true, persistCache: false, autoSites: [] } };
  const decodeW = (url) => new Promise((res) => { const i = new Image(); i.onload = () => res(i.naturalWidth); i.src = url; });
  const handlers = {
    'frame-init': async () => ({ active: false }),
    state: async () => ({ ok: true }),
    'ocr-prewarm': async () => ({ ok: true }),
    capture: async () => (S.shot ? { ok: true, dataUrl: S.shot } : { ok: false, error: 'no shot' }),
    ocr: async (m) => {
      const w = await decodeW(m.image);
      const sc = S.sc, s = w / sc.natural.w;
      S.log.push(['ocr', w, Math.round(s * 1000) / 1000]);
      const sb = (b) => ({ x0: b.x0 * s, y0: b.y0 * s, x1: b.x1 * s, y1: b.y1 * s });
      return { ok: true, paragraphs: sc.paras.map((p) => ({ ...p, bbox: sb(p.bbox), pitch: p.pitch * s, segs: p.segs.map((g) => ({ ...g, bbox: sb(g.bbox) })) })) };
    },
    translate: async (m) => {
      if (S.real) return new Promise((res) => { const id = ++S.seq; S.waits.set(id, res); window.__nodeTranslate(JSON.stringify({ id, m })); });
      const tr = S.sc.tr;
      S.log.push(['translate', m.texts.length]);
      return { ok: true, translations: m.texts.map((t) => (S.xform ? S.xform(tr[t] != null ? tr[t] : t) : (tr[t] != null ? tr[t] : t))), detected: 'es' };
    }
  };
  let onMsg = null;
  window.chrome = {
    runtime: {
      id: 'stub', lastError: undefined,
      sendMessage(msg, cb) { const h = handlers[msg.type]; Promise.resolve(h ? h(msg) : { ok: true }).then((r) => setTimeout(() => cb && cb(r), 0)); },
      onMessage: { addListener(fn) { onMsg = fn; } }
    },
    storage: {
      local: { get: async () => ({ settings: S.settings }) },
      session: { get: async () => ({}), set: async () => {} },
      onChanged: { addListener() {} }
    },
    i18n: { detectLanguage(t, cb) { cb({ languages: [{ language: 'es', percentage: 100 }] }); } }
  };
  window.__resolve = (id, r) => { const w = S.waits.get(id); S.waits.delete(id); w(r); };
  window.__send = (m) => new Promise((res) => onMsg(m, {}, res));
})();
`;

function pageHtml(name, dispW) {
  return `<!doctype html><meta charset="utf-8"><title>t</title>
<style>html,body{margin:0;background:#cfd3d8;font-family:sans-serif}#wrap{padding:20px}img#target{display:block;width:${dispW}px;height:auto}</style>
<div id="wrap"><img id="target"></div>
<script src="file:///${root.replace(/\\/g, '/')}/tests/overlay/scenarios.js"></script>
<script>
  window.__sc = buildScenario(${JSON.stringify(name)});
  window.__S.sc = window.__sc;
  const im = document.getElementById('target');
  window.__ready = new Promise((r) => { im.onload = r; });
  im.src = window.__sc.dataUrl;
</script>
<script src="file:///${root.replace(/\\/g, '/')}/langs.js"></script>
<script src="file:///${path.join(__dirname, '.out', 'content.open.js').replace(/\\/g, '/')}"></script>`;
}

async function measure(page) {
  return page.eval(`(() => {
    const host = document.getElementById('__stt_host__');
    const sr = host && host.shadowRoot;
    const boxes = sr ? [...sr.querySelectorAll('.box')] : [];
    const img = document.getElementById('target').getBoundingClientRect();
    const rows = boxes.map((b) => {
      const sp = b.querySelector('span'), r = b.getBoundingClientRect(), cs = getComputedStyle(sp);
      const clamped = /line-clamp/.test(sp.getAttribute('style') || '');
      return { text: sp.textContent.slice(0, 40), x: r.left, y: r.top, w: r.width, h: r.height, fs: parseFloat(cs.fontSize), lh: cs.lineHeight, sh: sp.scrollHeight, ch: b.clientHeight, clamped, hidden: sp.scrollHeight > b.clientHeight + 1 && !clamped, cls: b.className };
    });
    const overlaps = [];
    for (let i = 0; i < rows.length; i++) for (let j = i + 1; j < rows.length; j++) {
      const a = rows[i], c = rows[j];
      const w = Math.min(a.x + a.w, c.x + c.w) - Math.max(a.x, c.x), h = Math.min(a.y + a.h, c.y + c.h) - Math.max(a.y, c.y);
      if (w > 0.5 && h > 0.5) overlaps.push([a.text, c.text, +w.toFixed(1), +h.toFixed(1)]);
    }
    return { img: { x: img.left, y: img.top, w: img.width, h: img.height }, boxes: rows, overlaps, log: window.__S.log };
  })()`);
}

(async () => {
  let src = fs.readFileSync(path.join(root, 'content.js'), 'utf8');
  if (!/mode: 'closed'/.test(src)) throw new Error("content.js: attachShadow({ mode: 'closed' }) not found");
  fs.writeFileSync(path.join(__dirname, '.out', 'content.open.js'), src.replace("mode: 'closed'", "mode: 'open'"));
  const br = await launch(9333);
  const results = [];
  try {
    for (const name of scenarios) for (const dpr of dprs) {
      const page = await newPage(9333);
      await page.send('Page.addScriptToEvaluateOnNewDocument', { source: STUB });
      if (real) {
        await page.send('Runtime.addBinding', { name: '__nodeTranslate' });
        page.on('Runtime.bindingCalled', async (ev) => {
          const { id, m } = JSON.parse(ev.payload);
          const r = await bgx.translateTexts(m.texts, m.sl || 'auto', m.tl, m.mode, m.priority);
          if (args.includes('--dump')) console.log('   REAL', JSON.stringify(m.texts.map((t, i) => [t.slice(0, 50), (r.translations || [])[i]])).slice(0, 3000));
          await page.eval('window.__resolve(' + id + ', ' + JSON.stringify(r) + ')');
        });
      }
      const nat = { spread: [1100, 760], dark: [1100, 760], tiny: [240, 90], extreme: [700, 520], scaled: [600, 460] }[name];
      const vw = Math.round(1280 / dpr);
      const cssW = +flag('cssw', 0) || Math.min(nat[0], vw - 40);
      const dispH = Math.ceil((nat[1] * cssW) / nat[0]);
      await page.send('Emulation.setDeviceMetricsOverride', { width: vw, height: dispH + 60, deviceScaleFactor: dpr, mobile: false });
      const file = path.join(__dirname, '.out', `page-${name}.html`);
      fs.writeFileSync(file, pageHtml(name, cssW));
      const loaded = new Promise((r) => page.on('Page.loadEventFired', r));
      await page.send('Page.navigate', { url: 'file:///' + file.replace(/\\/g, '/') });
      await loaded;
      await page.eval('window.__ready');
      await new Promise((r) => setTimeout(r, 300));
      const shot = await page.shot(path.join(out, `${name}${tag}-${dpr}-orig.png`));
      if (real) await page.eval('window.__S.real = true; 1');
      if (args.includes('--noise')) await page.eval('window.__S.sc.paras.forEach((p, i) => { if (i % 3 === 0 && p.segs.length === 1) { p.text = "| " + p.text.replace(" ", " ~ ") + " |"; p.segs[0].text = p.text; } }); 1');
      await page.eval(`window.__S.shot = ${JSON.stringify(shot)}; 1`);
      if (flag('rep')) await page.eval('window.__S.xform = (t) => (t + " ").repeat(' + flag('rep') + ').trim(); 1');
      await page.eval(`window.__send({ type: 'start' }).then(() => 1)`);
      const t0 = Date.now();
      let n = 0;
      for (let i = 0; i < 120; i++) {
        await new Promise((r) => setTimeout(r, 100));
        n = await page.eval(`(() => { const h = document.getElementById('__stt_host__'); return h && h.shadowRoot ? h.shadowRoot.querySelectorAll('.box').length : 0; })()`);
        if (n > 0 && Date.now() - t0 > 600) break;
      }
      const firstBox = Date.now() - t0;
      await new Promise((r) => setTimeout(r, 700));
      const m = await measure(page);
      if (flag('grow')) { await page.eval('(() => { const i = document.getElementById("target"); i.style.width = (i.getBoundingClientRect().width * ' + flag('grow') + ') + "px"; window.dispatchEvent(new Event("resize")); })()'); await new Promise((r) => setTimeout(r, 700)); }
      const f = path.join(out, `${name}${tag}-${dpr}.png`);
      await page.shot(f);
      const fss = [...new Set(m.boxes.map((b) => b.fs.toFixed(1)))].join(',');
      const bad = m.boxes.filter((b) => b.hidden || b.clamped);
      console.log(`${name} dpr=${dpr} css=${cssW} boxes=${m.boxes.length} ready=${firstBox}ms fonts=[${fss}] overlaps=${m.overlaps.length} clipped=${m.boxes.filter((b) => b.hidden).length} ellipsis=${m.boxes.filter((b) => b.clamped).length}`);
      if (m.overlaps.length) console.log('   overlaps', JSON.stringify(m.overlaps));
      for (const b of bad) console.log('   bad', JSON.stringify({ t: b.text, fs: b.fs, h: b.h, sh: b.sh, ch: b.ch, clamped: b.clamped }));
      if (args.includes('--v')) for (const b of m.boxes) console.log('   ', b.cls.replace('box new ', ''), b.fs.toFixed(1), b.lh, Math.round(b.w) + 'x' + Math.round(b.h), JSON.stringify(b.text));
      results.push({ name, dpr, m });
      await page.close();
    }
  } finally { br.close(); }
  fs.writeFileSync(path.join(__dirname, '.out', 'last.json'), JSON.stringify(results, null, 1));
})().catch((e) => { console.error(e); process.exit(1); });
