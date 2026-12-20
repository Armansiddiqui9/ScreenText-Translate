// Dev-only. Runs inside the test page: draws a fake scanned page onto a canvas and describes what an OCR engine would answer.
// window.buildScenario(name, opts) -> { natural:{w,h}, paras:[ocr paragraphs in natural px], tr:{escapedSource: translatedHtml}, dataUrl }
(function () {
  const SERIF = 'Georgia, "Times New Roman", serif';
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  function wrap(ctx, text, w) {
    const words = text.split(/\s+/), lines = [];
    let cur = '';
    for (const wd of words) {
      const t = cur ? cur + ' ' + wd : wd;
      if (cur && ctx.measureText(t).width > w) { lines.push(cur); cur = wd; } else cur = t;
    }
    if (cur) lines.push(cur);
    return lines;
  }

  // draws a paragraph and returns the OCR-like description of it
  function para(ctx, text, x, y, w, o) {
    const fs = o.fs, lh = o.lh;
    ctx.font = (o.weight || '400') + ' ' + fs + 'px ' + (o.family || SERIF);
    ctx.fillStyle = o.ink || '#2a2118';
    ctx.textBaseline = 'alphabetic';
    const lines = o.lines || wrap(ctx, text, w);
    let maxW = 0;
    lines.forEach((l, k) => {
      const lw = ctx.measureText(l).width;
      maxW = Math.max(maxW, lw);
      const ox = o.center ? x + (w - lw) / 2 : x;
      ctx.fillText(l, ox, y + k * lh + fs);
    });
    const x0 = o.center ? x + (w - maxW) / 2 : x;
    const seg = { bbox: { x0: x0, y0: y + fs * 0.18, x1: x0 + maxW, y1: y + (lines.length - 1) * lh + fs * 1.12 }, lines: lines.length, text: lines.join(' ') };
    return { seg, h: lines.length * lh, lines };
  }

  const ES = {
    p1: 'Cuando llegó a la estación, el tren ya se había marchado hacía casi una hora y el andén estaba completamente vacío, salvo por un viejo que dormitaba sobre una maleta de cuero.',
    p2: 'No sabía qué hacer. Había prometido a su hermana que estaría en la ciudad antes del anochecer, pero ahora la única opción era esperar el tren de la mañana y buscar un lugar donde pasar la noche.',
    p3: 'El jefe de estación, un hombre pequeño con bigote, le ofreció una taza de café y le explicó que el pueblo más cercano estaba a dos kilómetros por un camino de tierra que se llenaba de barro cuando llovía.',
    p4: 'Aceptó el café.',
    p5: 'Afuera comenzaba a caer una lluvia fina, de esas que no parecen mojar pero lo empapan todo, y el viento traía un olor a hierba húmeda y a humo de leña que le recordó la casa de su infancia.',
    p6: 'Pasaron las horas lentamente.',
    p7: 'A medianoche, el viejo se despertó, miró a su alrededor sin sorpresa y le preguntó si también esperaba a alguien. Él respondió que no, que solo esperaba el tren, y el viejo sonrió como si supiera algo que él ignoraba todavía.',
    p8: 'Los dos hombres compartieron entonces el pan y el queso que el viejo guardaba en la maleta, y hablaron de cosas pequeñas: del precio del trigo, de la última cosecha, de los hijos que se habían ido a vivir lejos y que escribían cada vez menos.',
    p9: 'Al amanecer la lluvia cesó y una luz pálida cubrió los campos.',
    p10: 'El tren llegó puntual, con un silbido largo que despertó a los perros de todo el valle.',
    d1: '— ¿A dónde va usted tan temprano?',
    d2: '— A la ciudad —respondió él—. Tengo que ver a mi hermana.',
    d3: '— Entonces buen viaje.',
    h1: 'CAPÍTULO SEGUNDO',
    h2: 'La espera',
    cap: 'Estación de Valdeolmos, 1952. Fotografía de archivo.',
    hdr: '68'
  };
  const EN = {
    p1: 'When he reached the station, the train had already left almost an hour earlier and the platform was completely empty, except for an old man dozing on a leather suitcase.',
    p2: 'He did not know what to do. He had promised his sister he would be in the city before nightfall, but now the only option was to wait for the morning train and find somewhere to spend the night.',
    p3: 'The stationmaster, a small man with a moustache, offered him a cup of coffee and explained that the nearest village was two kilometres away along a dirt road that filled with mud when it rained.',
    p4: 'He accepted the coffee.',
    p5: 'Outside a fine rain was beginning to fall, the kind that does not seem to wet you but soaks everything, and the wind carried a smell of damp grass and woodsmoke that reminded him of the house of his childhood.',
    p6: 'The hours passed slowly.',
    p7: 'At midnight the old man woke, looked around without surprise and asked whether he was also waiting for someone. He answered no, that he was only waiting for the train, and the old man smiled as if he knew something he did not yet know.',
    p8: 'The two men then shared the bread and cheese the old man kept in his suitcase, and talked about small things: the price of wheat, the last harvest, the children who had gone to live far away and wrote less and less.',
    p9: 'At dawn the rain stopped and a pale light covered the fields.',
    p10: 'The train arrived on time, with a long whistle that woke the dogs of the whole valley.',
    d1: '— Where are you going so early?',
    d2: '— To the city —he answered—. I have to see my sister.',
    d3: '— Then have a good trip.',
    h1: 'CHAPTER TWO',
    h2: 'The Wait',
    cap: 'Valdeolmos Station, 1952. Archive photograph.',
    hdr: '68'
  };
  // a very long and a very short translation, for the extremes
  const LONG = 'In the end, after weighing every possibility with the patience of someone who has learned that haste is the enemy of good decisions, he concluded that the wisest course would be to remain exactly where he was, drinking the stationmaster\'s coffee and listening to the rain, until the morning brought either the train or some other unexpected consequence that he had not yet been able to imagine.';

  function mkPara(role, kind, seg, key, extra) { return Object.assign({ role, kind, key, text: seg.text, bbox: seg.bbox, lines: seg.lines, segs: [seg], confidence: 92, pitch: 0 }, extra || {}); }

  window.buildScenario = function (name, opts = {}) {
    const cv = document.createElement('canvas');
    let W = 1100, H = 760, paper = '#efe3c4', ink = '#2a2118';
    if (name === 'dark') { paper = '#14161c'; ink = '#e8e6df'; }
    if (name === 'tiny') { W = 240; H = 90; }
    if (name === 'extreme') { W = 700; H = 520; }
    cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = paper; ctx.fillRect(0, 0, W, H);
    const paras = [], tr = {};
    const add = (p, es, en, extra) => { paras.push(p); tr[esc(es)] = esc(en); void extra; };
    const FS = 17, LH = 24;
    const B = { fs: FS, lh: LH, ink };
    const addBody = (key, x, y, w, o) => {
      const r = para(ctx, ES[key], x, y, w, { ...B, ...(o || {}) });
      const p = mkPara('body', 'body', r.seg, key);
      p.pitch = LH;
      add(p, ES[key], EN[key]);
      return r.h;
    };

    if (name === 'spread') {
      // left page x 50..520, right page x 580..1050
      const LX = 50, RX = 580, CW = 470;
      ctx.strokeStyle = 'rgba(0,0,0,.18)'; ctx.beginPath(); ctx.moveTo(550, 0); ctx.lineTo(550, H); ctx.stroke();
      // page header (the number) + running title
      let r = para(ctx, ES.hdr, 275, 30, 40, { fs: 15, lh: 20, ink, center: true });
      let p = mkPara('header', 'header', r.seg, 'hdr'); p.pitch = 20; add(p, ES.hdr, EN.hdr);
      r = para(ctx, 'EL TREN DE LA MAÑANA', RX, 30, CW, { fs: 13, lh: 18, ink, weight: '600' });
      p = mkPara('header', 'header', r.seg, 'run'); p.pitch = 18; add(p, 'EL TREN DE LA MAÑANA', 'THE MORNING TRAIN');
      // left page
      let y = 78;
      r = para(ctx, ES.h1, LX, y, CW, { fs: 15, lh: 20, ink, weight: '700', center: true });
      p = mkPara('heading', 'heading', r.seg, 'h1'); p.pitch = 20; add(p, ES.h1, EN.h1); y += 34;
      r = para(ctx, ES.h2, LX, y, CW, { fs: 30, lh: 36, ink, weight: '700', center: true });
      p = mkPara('heading', 'heading', r.seg, 'h2'); p.pitch = 36; add(p, ES.h2, EN.h2); y += 62;
      for (const k of ['p1', 'p2', 'p3', 'p4']) { y += addBody(k, LX, y, CW) + 10; }
      // dialogue lines, one line each
      for (const k of ['d1', 'd2', 'd3']) { y += addBody(k, LX, y, CW) + 2; }
      y += 8;
      // paragraph that continues on the right page (2 segs)
      const wrapCtx = ctx; wrapCtx.font = FS + 'px ' + SERIF;
      const allLines = wrap(ctx, ES.p5, CW);
      const cut = Math.max(1, allLines.length - 2);
      const firstLines = allLines.slice(0, cut);
      // squeeze: the left part is what fits, the rest goes on the right page
      let ra = para(ctx, '', LX, y, CW, { ...B, lines: allLines.slice(0, 2) });
      const rest = allLines.slice(2);
      let rb = para(ctx, '', RX, 78, CW, { ...B, lines: rest.length ? rest : ['…'] });
      const splitP = { role: 'body', kind: 'split', key: 'p5', text: ra.seg.text + ' ' + rb.seg.text, bbox: { x0: LX, y0: ra.seg.bbox.y0, x1: RX + CW, y1: rb.seg.bbox.y1 }, lines: 2 + rest.length, segs: [ra.seg, rb.seg], confidence: 90, pitch: LH };
      paras.push(splitP); { const ws = EN.p5.split(" "); const k = Math.round(ws.length * ra.seg.text.length / (ra.seg.text.length + rb.seg.text.length)); tr[esc(ra.seg.text) + "<br>" + esc(rb.seg.text)] = esc(ws.slice(0, k).join(" ")) + "<br>" + esc(ws.slice(k).join(" ")); }
      void firstLines;
      // right page
      let y2 = 78 + rb.h + 10;
      for (const k of ['p6', 'p7', 'p8', 'p9', 'p10']) { y2 += addBody(k, RX, y2, CW) + 10; }
      // caption on a coloured band
      const bandY = H - 64;
      ctx.fillStyle = '#1f3a5f'; ctx.fillRect(RX, bandY, CW, 38);
      r = para(ctx, ES.cap, RX + 10, bandY + 8, CW - 20, { fs: 14, lh: 20, ink: '#f4f1e8', family: 'Arial, sans-serif' });
      p = mkPara('body', 'caption', r.seg, 'cap'); p.pitch = 20; add(p, ES.cap, EN.cap);
    } else if (name === 'dark') {
      let y = 40;
      for (const k of ['p1', 'p2', 'd1', 'd2', 'd3', 'p4', 'p6']) { y += addBody(k, 60, y, 460, { ink }) + (k[0] === 'd' ? 2 : 10); }
      let yy = 40;
      for (const k of ['p3', 'p9']) { yy += addBody(k, 580, yy, 460, { ink }) + 10; }
    } else if (name === 'tiny') {
      const r = para(ctx, 'Salida de emergencia', 20, 28, 200, { fs: 15, lh: 20, ink, weight: '600', center: true });
      const p = mkPara('body', 'body', r.seg, 'sx'); p.pitch = 20; add(p, 'Salida de emergencia', 'Emergency exit');
    } else if (name === 'extreme') {
      // columns of different density; very long / very short translations
      let y = 30;
      const r1 = para(ctx, ES.p4, 40, y, 300, B); let p = mkPara('body', 'body', r1.seg, 'a'); p.pitch = LH; add(p, ES.p4, 'Yes.'); y += r1.h + 14;
      const r2 = para(ctx, ES.p6, 40, y, 300, B); p = mkPara('body', 'body', r2.seg, 'b'); p.pitch = LH;
      add(p, ES.p6, 'The hours, one by one, in a long and almost unbearable procession, went by.'); y += r2.h + 14;
      const r3 = para(ctx, ES.p9, 40, y, 300, B); p = mkPara('body', 'body', r3.seg, 'c'); p.pitch = LH; add(p, ES.p9, LONG); y += r3.h + 14;
      const r4 = para(ctx, ES.p10, 40, y, 300, B); p = mkPara('body', 'body', r4.seg, 'd'); p.pitch = LH; add(p, ES.p10, EN.p10); y += r4.h + 14;
      // a single narrow line in the middle of a column
      const r5 = para(ctx, 'Sí.', 400, 40, 60, B); p = mkPara('body', 'body', r5.seg, 'e'); p.pitch = LH; add(p, 'Sí.', 'Yes, of course, whatever you say.');
      // a long paragraph next to a very long one
      const r6 = para(ctx, ES.p3, 400, 100, 260, B); p = mkPara('body', 'body', r6.seg, 'f'); p.pitch = LH; add(p, ES.p3, EN.p3 + ' ' + EN.p3);
    } else if (name === 'scaled') {
      // same as a small spread half, but shown at another CSS size
      let y = 30;
      for (const k of ['h2', 'p1', 'p2', 'd1', 'd2', 'p4', 'p3']) {
        if (k === 'h2') { const r = para(ctx, ES.h2, 40, y, 500, { fs: 30, lh: 36, ink, weight: '700', center: true }); const p = mkPara('heading', 'heading', r.seg, 'h2'); p.pitch = 36; add(p, ES.h2, EN.h2); y += 56; }
        else y += addBody(k, 40, y, 500) + (k[0] === 'd' ? 2 : 10);
      }
    }
    // OCR mock reply needs the whole list; the page keeps it
    return { natural: { w: W, h: H }, paras, tr, dataUrl: cv.toDataURL('image/png'), paper };
  };
})();
