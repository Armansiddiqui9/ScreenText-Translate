// Dev-only: Read aloud on a page whose text is a translated PICTURE (a two-page book scan translated by OCR).
//   node tests/speech/overlay.js
// The labels of the overlay are what the user sees, so they are what must be read (in book order: left page, then right page),
// highlighted where they are, and never the invisible text layer a page may have under the picture.
// Uses the OCR/translation stubs and the scan generator of tests/overlay; the voice is silent (volume 0) and the shadow root is opened, in copies only.
const fs = require('fs'), path = require('path');
const { launch, newPage } = require('../overlay/cdp');

const root = path.join(__dirname, '..', '..');
const work = 'D:/tmp/speech-test';
const out = 'D:/tmp/speech-shots';
fs.mkdirSync(work, { recursive: true }); fs.mkdirSync(out, { recursive: true });
const must = (src, a, b) => { if (!src.includes(a)) throw new Error('patch target missing: ' + a); return src.replace(a, b); };
fs.writeFileSync(path.join(work, 'content.js'), must(fs.readFileSync(path.join(root, 'content.js'), 'utf8'), "mode: 'closed'", "mode: 'open'"));
fs.writeFileSync(path.join(work, 'speech.js'), must(fs.readFileSync(path.join(root, 'speech.js'), 'utf8'), 'u.volume = 1;', 'u.volume = 0;'));
fs.copyFileSync(path.join(root, 'langs.js'), path.join(work, 'langs.js'));

const STUB = `
(() => {
  const S = window.__S = { sc: null, shot: null, spoken: [], session: {}, settings: { target: 'en', source: 'es', pageText: false, imageOcr: true, ocrLang: 'spa', hoverOriginal: true, persistCache: false, autoSites: [], voiceRate: 1.6 } };
  const decodeW = (url) => new Promise((res) => { const i = new Image(); i.onload = () => res(i.naturalWidth); i.src = url; });
  const handlers = {
    'frame-init': async () => ({ active: false }), state: async () => ({ ok: true }), 'ocr-prewarm': async () => ({ ok: true }),
    capture: async () => (S.shot ? { ok: true, dataUrl: S.shot } : { ok: false, error: 'no shot' }),
    ocr: async (m) => { const w = await decodeW(m.image), sc = S.sc, s = w / sc.natural.w; const sb = (b) => ({ x0: b.x0 * s, y0: b.y0 * s, x1: b.x1 * s, y1: b.y1 * s });
      return { ok: true, paragraphs: sc.paras.map((p) => ({ ...p, bbox: sb(p.bbox), pitch: p.pitch * s, segs: p.segs.map((g) => ({ ...g, bbox: sb(g.bbox) })) })) }; },
    translate: async (m) => { const tr = S.sc.tr; return { ok: true, translations: m.texts.map((t) => (tr[t] != null ? tr[t] : t)), detected: 'es' }; }
  };
  let onMsg = null;
  window.chrome = {
    runtime: { id: 'stub', lastError: undefined, sendMessage(msg, cb) { const h = handlers[msg.type]; Promise.resolve(h ? h(msg) : { ok: true }).then((r) => setTimeout(() => cb && cb(r), 0)); }, onMessage: { addListener(fn) { onMsg = fn; } } },
    storage: { local: { get: async () => ({ settings: S.settings }), set: async (o) => { S.settings = o.settings; } },
      session: { get: async (k) => { const o = {}; for (const x of [].concat(k)) if (x in S.session) o[x] = S.session[x]; return o; }, set: async (o) => { Object.assign(S.session, o); }, remove: async (k) => { for (const x of [].concat(k)) delete S.session[x]; } },
      onChanged: { addListener() {} } },
    i18n: { detectLanguage(t, cb) { cb({ isReliable: true, languages: [{ language: 'en', percentage: 99 }] }); } }
  };
  window.__send = (m) => new Promise((res) => onMsg(m, {}, res));
  const synth = window.speechSynthesis, orig = synth.speak.bind(synth);
  synth.speak = (u) => { S.spoken.push(u.text); return orig(u); };
})();`;

const W = 1100;
const html = (file) => `<!doctype html><meta charset="utf-8"><title>spread</title>
<style>html,body{margin:0;background:#cfd3d8;font-family:sans-serif}#wrap{position:relative;width:${W}px;margin:0 auto}img#target{display:block;width:${W}px;height:auto}
#layer{position:absolute;left:0;top:0;width:100%;color:transparent;font-size:18px;line-height:1.4}</style>
<div id="wrap"><img id="target"><div id="layer"><p style="margin:120px 60px">DECOYTEXT this invisible text layer is what the page itself holds under the picture, in the original language.</p><p style="margin:200px 60px">DECOYTWO more hidden words that must never be read aloud by the voice.</p></div></div>
<script src="file:///${root.replace(/\\/g, '/')}/tests/overlay/scenarios.js"></script>
<script>window.__sc = buildScenario('spread'); window.__S.sc = window.__sc; const im = document.getElementById('target'); window.__ready = new Promise((r) => { im.onload = r; }); im.src = window.__sc.dataUrl;</script>
<script src="file:///${work}/langs.js"></script><script src="file:///${work}/speech.js"></script><script src="file:///${work}/content.js"></script>`;

let fails = 0, passed = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (c, name, d) => { if (c) { passed++; console.log('  ok    ' + name); } else { fails++; console.log('  FAIL  ' + name + (d !== undefined ? '\n        ' + JSON.stringify(d) : '')); } };
const SR = `document.getElementById('__stt_host__').shadowRoot`;
async function until(page, expr, ms = 20000, what = expr) { const t0 = Date.now(); for (;;) { let v; try { v = await page.eval(expr); } catch (e) { v = false; } if (v) return v; if (Date.now() - t0 > ms) throw new Error('timed out: ' + what); await sleep(80); } }

(async () => {
  const br = await launch(9471, ['--mute-audio']);
  let page;
  try {
    page = await newPage(9471);
    await page.send('Emulation.setDeviceMetricsOverride', { width: 1180, height: 760, deviceScaleFactor: 1, mobile: false });
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: STUB });
    const file = path.join(work, 'spread.html');
    fs.writeFileSync(file, html());
    const loaded = new Promise((r) => page.on('Page.loadEventFired', r));
    await page.send('Page.navigate', { url: 'file:///' + file.replace(/\\/g, '/') });
    await loaded; await page.eval('window.__ready'); await sleep(300);
    await page.eval(`window.__S.shot = ${JSON.stringify(await page.shot())}; 1`);
    await page.eval(`window.__send({ type: 'start' }).then(() => 1)`);
    await until(page, `${SR}.querySelectorAll('.box').length > 8`, 20000, 'translated labels');
    await sleep(900);
    const boxes = await page.eval(`[...${SR}.querySelectorAll('.box')].map((b) => { const r = b.getBoundingClientRect(); return { t: b.textContent.trim(), x: r.left, y: r.top, w: r.width, h: r.height }; })`);
    console.log(`(${boxes.length} translated labels on the page)`);

    await page.send('Runtime.evaluate', { expression: 'window.__send({ type: "read" })', userGesture: true, awaitPromise: true });
    await until(page, 'window.__S.spoken.length >= 6', 60000, 'six sentences');
    await page.shot(path.join(out, '6-overlay-reading.png'));
    const said = await page.eval('window.__S.spoken.slice()');
    const all = said.join(' ');
    check(!/DECOY/.test(all), 'the invisible text layer under the picture is not read', said.slice(0, 3));
    const norm = (s) => s.replace(/\s+/g, ' ').trim();
    const inBoxes = said.filter((s) => boxes.some((b) => norm(b.t).includes(norm(s).replace(/[.!?]+$/, '')))).length;
    check(inBoxes >= said.length - 1, 'what is read is the translated text shown on the screen', { said: said.slice(0, 4), boxes: boxes.slice(0, 3).map((b) => b.t.slice(0, 40)) });
    check(!/MORNING TRAIN|^\d+$/.test(said[0]), 'running heads and page numbers are not read first', said[0]);
    // book order: everything on the left page before anything on the right page
    const mid = 550 * (boxes.length ? 1 : 1);
    const pageOf = (s) => { const b = boxes.find((bx) => norm(bx.t).includes(norm(s).replace(/[.!?]+$/, ''))); if (!b) return -1; const imgLeft = 0; return b.x + b.w / 2 < (document_mid || 0) ? 0 : 1; };
    const imgRect = await page.eval(`(() => { const r = document.getElementById('target').getBoundingClientRect(); return { l: r.left, w: r.width }; })()`);
    var document_mid = imgRect.l + imgRect.w / 2;
    const pages = said.map(pageOf).filter((p) => p >= 0);
    let flips = 0; for (let i = 1; i < pages.length; i++) if (pages[i] !== pages[i - 1]) flips++;
    check(pages.length > 3 && flips <= 1 && pages[0] === 0, 'reading follows the book: the left page first, then the right page', pages);
    // the highlight sits on the label being read
    const hl = await page.eval(`[...${SR}.querySelectorAll('.rd i')].map((i) => { const r = i.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })`);
    const lbl = await page.eval(`${SR}.querySelector('.player .lbl').textContent`);
    const host = boxes.find((b) => norm(b.t).includes(norm(lbl).replace(/…$/, '').replace(/[.!?]+$/, '').slice(0, 30)));
    check(hl.length > 0, 'the sentence being read is highlighted');
    check(host && hl.every((r) => r.x >= host.x - 6 && r.x + r.w <= host.x + host.w + 6 && r.y >= host.y - 6 && r.y + r.h <= host.y + host.h + 6), 'and the highlight lies on the label that holds it', { hl: hl.slice(0, 2), host: host && { x: host.x, y: host.y, w: host.w, h: host.h }, lbl });
  } catch (e) {
    fails++; console.log('  FAIL  ' + ((e && e.stack) || e));
    try { if (page) await page.shot(path.join(out, 'overlay-failure.png')); } catch (e2) { /* ignore */ }
  }
  br.close();
  console.log(`\n${fails ? 'FAILED' : 'PASSED'}: ${passed} passed, ${fails} failed   (screenshots: ${out})`);
  process.exit(fails ? 1 : 0);
})();
