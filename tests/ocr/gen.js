'use strict';
// Renders the HTML cases of cases.js in headless Chrome, screenshots them, applies "scan" effects (blur, noise, JPEG)
// and writes images/<id>.jpg + images/<id>.json (ground truth next to each image). Called by run.js.
const fs = require('fs');
const path = require('path');
const { cases } = require('./cases');

const OUT = path.join(__dirname, 'images');

async function fillSpread(page, c) {
  return page.evaluate(({ sel, paras }) => {
    const box = document.querySelector(sel);
    const over = () => box.scrollWidth > box.clientWidth + 2;
    let n = 0;
    const els = [];
    for (const p of paras) {
      const el = document.createElement('p');
      el.innerHTML = p.html;
      box.appendChild(el);
      if (over()) { el.remove(); break; }
      els.push(el); n++;
    }
    // does the last-but-one columns' paragraph flow over the gutter?
    const mid = box.getBoundingClientRect().left + box.clientWidth / 2;
    let flow = -1;
    els.forEach((el, i) => {
      const r = document.createRange(); r.selectNodeContents(el);
      const rs = [...r.getClientRects()];
      if (rs.some((q) => q.right < mid) && rs.some((q) => q.left > mid)) flow = i;
    });
    return { n, flow };
  }, { sel: c.fill.sel, paras: c.fill.paras.map((t) => ({ html: c.fill.shy(t) })) });
}

async function effects(page, dataUrl, fx) {
  return page.evaluate(async (src, fx) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    const cv = document.createElement('canvas');
    cv.width = img.naturalWidth; cv.height = img.naturalHeight;
    const cx = cv.getContext('2d', { willReadFrequently: true });
    if (fx.blur) cx.filter = `blur(${fx.blur}px)`;
    cx.drawImage(img, 0, 0);
    cx.filter = 'none';
    if (fx.noise) {
      const d = cx.getImageData(0, 0, cv.width, cv.height), a = d.data;
      let seed = 12345;
      const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
      for (let i = 0; i < a.length; i += 4) {
        const n = (rnd() + rnd() + rnd() - 1.5) * fx.noise * 2;
        a[i] += n; a[i + 1] += n; a[i + 2] += n;
      }
      cx.putImageData(d, 0, 0);
    }
    return cv.toDataURL('image/jpeg', fx.jpeg || 0.85);
  }, dataUrl, fx);
}

async function generate(browser, { regen = false, only = null } = {}) {
  fs.mkdirSync(OUT, { recursive: true });
  const fxPage = await browser.newPage();
  await fxPage.goto('about:blank');
  const made = [];
  for (const c of cases) {
    if (only && !only.includes(c.id)) continue;
    const jf = path.join(OUT, c.id + '.jpg'), tf = path.join(OUT, c.id + '.json');
    if (!regen && fs.existsSync(jf) && fs.existsSync(tf)) continue;
    const page = await browser.newPage();
    await page.setViewport({ width: c.vw || c.w, height: c.vh || c.h, deviceScaleFactor: c.dpr || 1 });
    await page.setContent(c.html, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    let truth = c.truth, note = '';
    if (c.fill) {
      const r = await fillSpread(page, c);
      note = `${r.n} paragraphs fit` + (r.flow >= 0 ? `, paragraph #${r.flow} flows left->right` : ', WARNING: no paragraph flows across the gutter');
      truth = c.truthPrefix.concat([{ role: 'heading', text: c.heading }], c.fill.paras.slice(0, r.n).map((t) => ({ role: 'body', text: t, flows: false })));
      if (r.flow >= 0) truth[c.truthPrefix.length + 1 + r.flow].flows = true;
    }
    const png = await page.screenshot({ type: 'png', clip: { x: 0, y: 0, width: c.vw || c.w, height: c.vh || c.h } });
    await page.close();
    const fx = c.effects || {};
    const url = await effects(fxPage, 'data:image/png;base64,' + Buffer.from(png).toString('base64'), fx);
    fs.writeFileSync(jf, Buffer.from(url.split(',')[1], 'base64'));
    fs.writeFileSync(tf, JSON.stringify({ id: c.id, desc: c.desc, lang: c.ocrLang, size: [(c.vw || c.w) * (c.dpr || 1), (c.vh || c.h) * (c.dpr || 1)], maxChars: c.maxChars || 0, effects: fx, note, truth }, null, 1));
    made.push(c.id + (note ? ' (' + note + ')' : ''));
  }
  await fxPage.close();
  return made;
}

module.exports = { generate, OUT };
