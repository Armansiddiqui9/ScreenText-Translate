/* ScreenText Translate homepage. No dependencies.
   Three canvas scenes (opening page scan, sign repaint, logo resolve) share one pixel language:
   coarse cells that sharpen as you scroll, and Bayer-dither edges that dissolve into the page. */
(function () {
  'use strict';
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  var BG = '#060c0b', ACC = '#4fd1a0', CELL = '#0f1d1a';
  var clamp = function (v, a, b) { return Math.max(a === undefined ? 0 : a, Math.min(b === undefined ? 1 : b, v)); };
  var lerp = function (a, b, t) { return a + (b - a) * t; };
  var easeOut = function (t) { return 1 - Math.pow(1 - t, 3); };

  /* ---------- shared helpers ---------- */
  function mk(w, h) { var c = document.createElement('canvas'); c.width = Math.max(1, w); c.height = Math.max(1, h); return c; }

  var BAYER = (function () {
    var m = [[0]], q = [[0, 2], [3, 1]];
    while (m.length < 8) {
      var s = m.length, n = [];
      for (var y = 0; y < s * 2; y++) { n[y] = []; for (var x = 0; x < s * 2; x++) n[y][x] = 4 * m[y % s][x % s] + q[y >= s ? 1 : 0][x >= s ? 1 : 0]; }
      m = n;
    }
    return m.map(function (r) { return r.map(function (v) { return (v + .5) / 64; }); });
  })();

  /* A canvas of page-coloured square cells; where `cover(x, y)` (0..1) beats the Bayer threshold the
     cell is filled, so a scene's edge breaks up into pixels and melts into the page. */
  function ditherMask(w, h, dpr, cell, cover) {
    var c = mk(w * dpr, h * dpr), x = c.getContext('2d'), px = cell * dpr;
    x.fillStyle = BG;
    for (var cy = 0; cy * cell < h; cy++) for (var cx = 0; cx * cell < w; cx++) {
      if (cover((cx + .5) * cell / w, (cy + .5) * cell / h) > BAYER[cy % 8][cx % 8]) x.fillRect(cx * px, cy * px, px, px);
    }
    return c;
  }

  /* Downsample to coarse cells (`cell` px per cell) with repeated halving so thin strokes survive. */
  function pixelate(src, cell) {
    var tw = Math.max(1, Math.ceil(src.width / cell)), th = Math.max(1, Math.ceil(src.height / cell)), cur = src;
    while (cur.width / 2 > tw && cur.height / 2 > th) {
      var h2 = mk(Math.ceil(cur.width / 2), Math.ceil(cur.height / 2)), hx = h2.getContext('2d');
      hx.imageSmoothingEnabled = true; hx.imageSmoothingQuality = 'high'; hx.drawImage(cur, 0, 0, h2.width, h2.height); cur = h2;
    }
    var out = mk(tw, th), ox = out.getContext('2d');
    ox.imageSmoothingEnabled = true; ox.imageSmoothingQuality = 'high'; ox.drawImage(cur, 0, 0, tw, th);
    out.cell = cell;
    return out;
  }
  function drawCells(ctx, p, alpha) {
    ctx.save(); ctx.imageSmoothingEnabled = false; ctx.globalAlpha = alpha; ctx.drawImage(p, 0, 0, p.width * p.cell, p.height * p.cell); ctx.restore();
  }
  function wrapText(ctx, text, maxW) {
    var words = text.split(' '), lines = [], cur = '';
    words.forEach(function (w) { var t = cur ? cur + ' ' + w : w; if (cur && ctx.measureText(t).width > maxW) { lines.push(cur); cur = w; } else cur = t; });
    if (cur) lines.push(cur);
    return lines;
  }
  function visibility(el, cb) {
    if (!('IntersectionObserver' in window)) { cb(true); return; }
    new IntersectionObserver(function (es) { cb(es[0].isIntersecting); }, { rootMargin: '10% 0px' }).observe(el);
  }
  function runwayProgress(el, hold) {
    var r = el.getBoundingClientRect(), run = el.offsetHeight - innerHeight;
    return run <= 0 ? 1 : clamp(-r.top / (run * (hold || 1)));
  }
  var raf = function (fn) { var queued = false; return function () { if (queued) return; queued = true; requestAnimationFrame(function () { queued = false; fn(); }); }; };

  /* ---------- nav ---------- */
  var nav = $('#nav');
  function onScroll() { nav.classList.toggle('scrolled', window.scrollY > 24); }
  onScroll(); addEventListener('scroll', onScroll, { passive: true });

  /* ---------- download buttons always point at the newest release zip.
          1. release.json is written by the "Deploy homepage" workflow, so it is correct the
             moment a release is published and costs no GitHub API call;
          2. if it is missing (local preview, no release yet) ask the GitHub API;
          3. otherwise the plain "latest release" link in the HTML stays. ---- */
  var dl = $$('[data-download]'), KEY = 'st-latest';
  function applyRelease(r) {
    if (!r || !r.zip) return;
    dl.forEach(function (a) {
      a.href = r.zip; a.title = 'Version ' + r.tag + ' (zip)' + (r.sha256 ? ' - SHA-256 ' + r.sha256 : '');
      if (a.classList.contains('btn') && !a.querySelector('.ver')) { var s = document.createElement('span'); s.className = 'ver'; s.textContent = r.tag; a.appendChild(s); }
    });
  }
  function fromApi() {
    return fetch('https://api.github.com/repos/Armansiddiqui9/ScreenText-Translate/releases/latest', { headers: { Accept: 'application/vnd.github+json' } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        var asset = j && (j.assets || []).filter(function (a) { return /\.zip$/i.test(a.name); })[0];
        return asset ? { tag: j.tag_name, zip: asset.browser_download_url } : null;
      });
  }
  function fromSite() {
    return fetch('release.json', { cache: 'no-cache' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) { return j && j.zip && /^https:\/\/github\.com\//.test(j.zip) ? j : null; })
      .catch(function () { return null; });
  }
  try {
    var cached = JSON.parse(sessionStorage.getItem(KEY) || 'null');
    if (cached) applyRelease(cached);
    else fromSite()
      .then(function (r) { return r || fromApi(); })
      .then(function (r) { if (r) { sessionStorage.setItem(KEY, JSON.stringify(r)); applyRelease(r); } })
      .catch(function () {});
  } catch (e) {}

  /* ---------- 1. opening shot: a pixelated Spanish page is scanned and repainted in English ---------- */
  var ES = { heads: ['Capítulo 3', 'El río'], texts: [
    'El río baja de la montaña con prisa, como quien lleva una noticia. Pasa junto a los pinos, deja atrás el puente de piedra y, cuando por fin llega al valle, se detiene un momento a contar lo que',
    'vio. Los campos escuchan en silencio, y las nubes, que lo saben todo, fingen que no han oído nada.'] };
  var EN = { heads: ['Chapter 3', 'The river'], texts: [
    'The river comes down from the mountain in a hurry, like someone carrying news. It passes the pines, leaves the stone bridge behind and, when it finally reaches the valley, it pauses for a moment to tell what',
    'it saw. The fields listen in silence, and the clouds, who know everything, pretend they have heard nothing.'] };

  function openingScene() {
    var cv = $('#scene'), hero = $('#hero'), ctx = cv.getContext('2d');
    var W, H, dpr, R, cols, fs, lh, es, en, boxes, pix, mask, gutterX, visible = true, intro = 0;

    function paint(T, color, rec) {
      var c = mk(W * dpr, H * dpr), x = c.getContext('2d');
      x.setTransform(dpr, 0, 0, dpr, 0, 0); x.fillStyle = color;
      cols.forEach(function (col, i) {
        var y = R.y0;
        x.font = '500 ' + (fs * .7).toFixed(1) + 'px "IBM Plex Mono", monospace'; x.letterSpacing = '1.5px';
        x.textAlign = i === 1 && cols.length > 1 ? 'right' : 'left';
        x.fillText(T.heads[i].toUpperCase(), x.textAlign === 'right' ? col.x + col.w : col.x, y);
        x.textAlign = 'left'; x.letterSpacing = '0px'; x.font = '400 ' + fs + 'px Newsreader, Georgia, serif';
        y += lh * 1.5;
        wrapText(x, T.texts[i], col.w).forEach(function (l) {
          if (y > R.y1) return;
          x.fillText(l, col.x, y);
          if (rec) rec.push({ x: col.x, y: y - fs * .95, w: x.measureText(l).width, h: fs * 1.3 });
          y += lh;
        });
      });
      return c;
    }

    function build() {
      dpr = Math.min(devicePixelRatio || 1, 2);
      W = cv.clientWidth; H = cv.clientHeight; cv.width = W * dpr; cv.height = H * dpr;
      var mobile = W < 1000;
      fs = mobile ? 15 : clamp(W * .0135, 15, 22); lh = fs * 1.6;
      if (mobile) { R = { x0: 16, x1: W - 16, y0: Math.round(H * .62), y1: H - 22 }; cols = [{ x: R.x0, w: R.x1 - R.x0 }]; }
      else {
        R = { x0: Math.round(W * .5), x1: W - Math.round(W * .04), y0: Math.round(H * .3), y1: Math.round(H * .8) };
        var gap = 40, cw = (R.x1 - R.x0 - gap) / 2;
        cols = [{ x: R.x0, w: cw }, { x: R.x0 + cw + gap, w: cw }];
      }
      var esT = mobile ? { heads: [ES.heads[0]], texts: [ES.texts[0] + ' ' + ES.texts[1]] } : ES;
      var enT = mobile ? { heads: [EN.heads[0]], texts: [EN.texts[0] + ' ' + EN.texts[1]] } : EN;
      boxes = [];
      es = paint(esT, '#d6cdb2', boxes); en = paint(enT, '#c4f5de');
      pix = [5, 10, 20].map(function (c) { return pixelate(es, c * dpr); });
      gutterX = cols.length > 1 ? R.x0 + (R.x1 - R.x0) / 2 : -9;
      var d0 = Math.min(.93, (R.y1 + 16) / H);
      mask = ditherMask(W, H, dpr, 8, function (u, v) { return Math.max(clamp((v - d0) / (1 - d0)), clamp(1 - v / .1) * .85); });
    }

    function render(p) {
      var BW = 96, sx = lerp(R.x0 - BW - 10, R.x1 + 260, p);
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.fillStyle = BG; ctx.fillRect(0, 0, cv.width, cv.height);
      function clipX(a, b) { a = Math.max(a, 0); b = Math.min(b, W); if (b <= a) return false; ctx.save(); ctx.beginPath(); ctx.rect(a * dpr, 0, (b - a) * dpr, cv.height); ctx.clip(); return true; }
      [[sx, sx + 90, 0], [sx + 90, sx + 230, 1], [sx + 230, W, 2]].forEach(function (z) { if (clipX(z[0], z[1])) { drawCells(ctx, pix[z[2]], .8); ctx.restore(); } });
      if (clipX(0, sx - BW)) { ctx.drawImage(en, 0, 0); ctx.restore(); }
      if (clipX(sx - BW, sx)) {
        ctx.drawImage(es, 0, 0);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.lineWidth = 1;
        boxes.forEach(function (l) {
          if (l.x + l.w < sx - BW || l.x > sx) return;
          ctx.fillStyle = 'rgba(79,209,160,.12)'; ctx.fillRect(l.x - 3, l.y - 2, l.w + 6, l.h + 4);
          ctx.strokeStyle = ACC; ctx.strokeRect(l.x - 2.5, l.y - 1.5, l.w + 5, l.h + 3);
        });
        ctx.restore();
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (gutterX > 0) { ctx.fillStyle = 'rgba(233,239,230,.1)'; ctx.fillRect(Math.round(gutterX), R.y0 - 8, 1, R.y1 - R.y0 + 8); }
      var a = clamp((R.x1 + 90 - sx) / 80) * clamp((sx - R.x0 + BW + 10) / 20);
      if (a > 0) {
        ctx.globalAlpha = a; ctx.fillStyle = ACC; ctx.fillRect(Math.round(sx) - 1, R.y0 - 30, 2, R.y1 - R.y0 + 48);
        for (var k = 0; k < 26; k++) { var yy = R.y0 - 30 + ((k * 37) % (R.y1 - R.y0 + 44)), off = 4 + ((k * 5) % 5) * 5; ctx.globalAlpha = a * (1 - off / 34); ctx.fillRect(Math.round(sx) - off - 3, yy, 3, 3); }
        ctx.globalAlpha = a; ctx.font = '500 11px "IBM Plex Mono", monospace'; ctx.fillText('ES → EN', sx + 8, R.y0 - 24);
        ctx.globalAlpha = 1;
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(mask, 0, 0);
    }

    function current() {
      if (reduce) return 1;
      var sp = runwayProgress(hero);
      return Math.max(intro, sp > .002 ? .38 + .62 * sp : 0);
    }
    var draw = raf(function () { if (visible) render(current()); });
    function start() {
      build(); render(current());
      if (!reduce) {
        var t0 = null;
        setTimeout(function () {
          (function step(t) { if (t0 === null) t0 = t; var k = clamp((t - t0) / 2600); intro = .38 * easeOut(k); render(current()); if (k < 1) requestAnimationFrame(step); })(performance.now());
        }, 350);
      }
    }
    visibility(hero, function (v) { visible = v; if (v) draw(); });
    addEventListener('scroll', draw, { passive: true });
    var rt; addEventListener('resize', function () { clearTimeout(rt); rt = setTimeout(function () { build(); render(current()); }, 150); });
    start();
  }

  /* ---------- 2. sign scene: select, read, repaint ---------- */
  function signScene() {
    var cv = $('#sign'), sec = $('#how'), ctx = cv.getContext('2d'), beats = $$('#beats li');
    var W, H, dpr, base, pixB, mask, SR, T, cols = {}, sign, visible = false, last = -1;
    var FR = 'SORTIE DE SECOURS', EN_T = 'EMERGENCY EXIT';

    function rng(seed) { return function () { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }; }
    function hex(r, g, b) { return '#' + [r, g, b].map(function (v) { return ('0' + Math.round(v).toString(16)).slice(-2); }).join('').toUpperCase(); }

    function build() {
      dpr = Math.min(devicePixelRatio || 1, 2);
      W = cv.clientWidth; H = cv.clientHeight; cv.width = W * dpr; cv.height = H * dpr;
      base = mk(W * dpr, H * dpr);
      var b = base.getContext('2d'), r = rng(7); b.setTransform(dpr, 0, 0, dpr, 0, 0);
      b.fillStyle = '#12201d'; b.fillRect(0, 0, W, H);
      b.fillStyle = '#182b27'; b.fillRect(W * .04, H * .07, W * .92, H * .66);
      b.fillStyle = '#0b1513'; b.fillRect(0, H * .8, W, H * .2);
      b.fillStyle = 'rgba(0,0,0,.35)'; b.fillRect(W * .04, H * .73, W * .92, 3);
      var sw = W * .66, sh = sw * .3, sx0 = (W - sw) / 2, sy0 = H * .22;
      b.fillStyle = '#1f8a5b'; b.fillRect(sx0, sy0, sw, sh);
      b.strokeStyle = '#f4faf6'; b.lineWidth = 3; b.strokeRect(sx0 + 7, sy0 + 7, sw - 14, sh - 14);
      var size = sh * .36; b.font = '700 ' + size + 'px "Hanken Grotesk", sans-serif'; b.textBaseline = 'alphabetic'; b.textAlign = 'center';
      while (b.measureText(FR).width > sw * .8) { size -= 1; b.font = '700 ' + size + 'px "Hanken Grotesk", sans-serif'; }
      var tw = b.measureText(FR).width, cy = sy0 + sh / 2;
      b.fillStyle = '#f4faf6'; b.fillText(FR, W / 2, cy + size * .35);
      T = { x: W / 2 - tw / 2, y: cy - size * .36, w: tw, h: size * .72, size: size };
      var px = 4;
      for (var y = 0; y < H; y += px) for (var x = 0; x < W; x += px) {
        var v = r(); if (v < .22) { b.fillStyle = v < .11 ? 'rgba(255,255,255,.05)' : 'rgba(0,0,0,.14)'; b.fillRect(x, y, px, px); }
      }
      SR = { x: sx0 - 18, y: sy0 - 18, w: sw + 36, h: sh + 36 };
      /* sample the picture itself: paper (background) and ink (text) colours */
      var d = b.getImageData(Math.floor(T.x * dpr), Math.floor(T.y * dpr), Math.ceil(T.w * dpr), Math.ceil(T.h * dpr)), q = d.data, w = d.width, h = d.height, i;
      var bg = [0, 0, 0];
      [[T.x - 8, T.y + T.h / 2], [T.x + T.w + 8, T.y + T.h / 2], [W / 2, T.y - 8], [W / 2, T.y + T.h + 8]].forEach(function (c) {
        var px = b.getImageData(Math.round(c[0] * dpr), Math.round(c[1] * dpr), 1, 1).data; bg[0] += px[0] / 4; bg[1] += px[1] / 4; bg[2] += px[2] / 4;
      });
      var dist = function (j) { return Math.abs(q[j] - bg[0]) + Math.abs(q[j + 1] - bg[1]) + Math.abs(q[j + 2] - bg[2]); }, mx = 0;
      for (i = 0; i < q.length; i += 4) mx = Math.max(mx, dist(i));
      var ink = [0, 0, 0], n = 0;
      for (i = 0; i < q.length; i += 4) if (dist(i) > mx * .85) { ink[0] += q[i]; ink[1] += q[i + 1]; ink[2] += q[i + 2]; n++; }
      sign = { paper: hex(bg[0], bg[1], bg[2]), ink: n ? hex(ink[0] / n, ink[1] / n, ink[2] / n) : '#F4FAF6', size: size };
      pixB = pixelate(base, 7 * dpr);
      mask = ditherMask(W, H, dpr, 8, function (u, v) { return Math.max(clamp(1 - u / .12), clamp((u - .88) / .12), clamp(1 - v / .12), clamp((v - .88) / .12)); });
    }

    function render(q) {
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.drawImage(base, 0, 0);
      var a = easeOut(clamp(q / .26)), b = clamp((q - .26) / .34), c = easeOut(clamp((q - .6) / .3));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      var bw = lerp(10, SR.w, a), bh = lerp(10, SR.h, a);
      if (a > 0) {
        ctx.fillStyle = 'rgba(6,12,11,.55)'; ctx.beginPath(); ctx.rect(0, 0, W, H); ctx.rect(SR.x, SR.y, bw, bh); ctx.fill('evenodd');
      }
      if (b > 0) {
        var fx = SR.x + SR.w * b;
        if (b < 1) { ctx.save(); ctx.beginPath(); ctx.rect(fx, SR.y, SR.x + SR.w - fx, SR.h); ctx.clip(); ctx.setTransform(1, 0, 0, 1, 0, 0); drawCells(ctx, pixB, 1); ctx.restore(); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); }
        ctx.globalAlpha = clamp(1 - c * 2); ctx.strokeStyle = ACC; ctx.lineWidth = 1.5; ctx.fillStyle = 'rgba(79,209,160,.14)';
        ctx.fillRect(T.x - 6, T.y - 6, T.w + 12, T.h + 12); ctx.strokeRect(T.x - 5.5, T.y - 5.5, T.w + 11, T.h + 11);
        ctx.globalAlpha = 1;
        if (b < 1) { ctx.fillStyle = ACC; ctx.fillRect(fx - 1, SR.y, 2, SR.h); }
      }
      if (c > 0) {
        var sw = (T.w + 14) * c, rx = T.x - 7, ry = T.y - 7, rh = T.h + 14;
        ctx.fillStyle = sign.paper; ctx.fillRect(rx, ry, sw, rh);
        ctx.save(); ctx.beginPath(); ctx.rect(rx, ry, sw, rh); ctx.clip();
        var size = T.size; ctx.font = '700 ' + size + 'px "Hanken Grotesk", sans-serif'; ctx.textAlign = 'center';
        while (ctx.measureText(EN_T).width > T.w && size > 8) { size -= 1; ctx.font = '700 ' + size + 'px "Hanken Grotesk", sans-serif'; }
        ctx.fillStyle = sign.ink; ctx.fillText(EN_T, W / 2, T.y + T.h / 2 + size * .35); ctx.restore();
      }
      if (a > 0) {
        ctx.globalAlpha = a; ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.setLineDash([6, 4]);
        ctx.strokeRect(SR.x + .5, SR.y + .5, bw, bh); ctx.setLineDash([]);
        if (q < .3) { var cx = SR.x + bw, cy2 = SR.y + bh; ctx.beginPath(); ctx.moveTo(cx - 9, cy2); ctx.lineTo(cx + 9, cy2); ctx.moveTo(cx, cy2 - 9); ctx.lineTo(cx, cy2 + 9); ctx.stroke(); }
        ctx.globalAlpha = 1;
      }
      var s = clamp((b - .5) * 2);
      if (s > 0) {
        ctx.globalAlpha = s; ctx.font = '500 11px "IBM Plex Mono", monospace'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
        var ly = SR.y + SR.h + 16;
        ctx.fillStyle = sign.paper; ctx.fillRect(SR.x, ly - 6, 12, 12); ctx.fillStyle = '#cfe0d8'; ctx.fillText('paper ' + sign.paper, SR.x + 18, ly);
        ctx.fillStyle = sign.ink; ctx.fillRect(SR.x + 128, ly - 6, 12, 12); ctx.fillStyle = '#cfe0d8'; ctx.fillText('ink ' + sign.ink, SR.x + 146, ly);
        ctx.textBaseline = 'alphabetic'; ctx.globalAlpha = 1;
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(mask, 0, 0);
      var step = q < .26 ? 0 : q < .6 ? 1 : 2;
      if (step !== last) { last = step; beats.forEach(function (li, i) { li.classList.toggle('on', i === step); }); }
    }

    function current() { return reduce ? 1 : runwayProgress(sec, .85); }
    var draw = raf(function () { if (visible) render(current()); });
    function start() { build(); render(current()); }
    visibility(sec, function (v) { visible = v; if (v) draw(); });
    addEventListener('scroll', draw, { passive: true });
    var rt; addEventListener('resize', function () { clearTimeout(rt); rt = setTimeout(function () { build(); render(current()); }, 150); });
    start();
  }

  /* ---------- 3. logo resolves from coarse pixels ---------- */
  function logoScene() {
    var cv = $('#logo-px'), ctx = cv.getContext('2d'), N = 128, levels = [], lastLv = -1;
    cv.width = N; cv.height = N;
    var edge = ditherMask(N, N, 1, 2, function (u, v) { var d = Math.min(u, 1 - u, v, 1 - v); return clamp(1 - d / .1); });
    var img = new Image();
    img.onload = function () {
      var src = mk(N, N), s = src.getContext('2d'), pad = N * .14, r = Math.min((N - pad * 2) / img.width, (N - pad * 2) / img.height);
      s.fillStyle = '#ffffff'; s.fillRect(0, 0, N, N);
      s.drawImage(img, (N - img.width * r) / 2, (N - img.height * r) / 2, img.width * r, img.height * r);
      levels = [32, 16, 8, 4, 2, 1].map(function (c) { return c === 1 ? src : pixelate(src, c); });
      draw();
    };
    img.src = 'logo.svg';
    function draw() {
      if (!levels.length) return;
      var r = reduce ? 1 : clamp((innerHeight - cv.getBoundingClientRect().top) / (innerHeight * .75));
      var lv = Math.min(5, Math.floor(r * 6));
      if (lv === lastLv) return; lastLv = lv;
      var p = levels[lv]; ctx.clearRect(0, 0, N, N); ctx.imageSmoothingEnabled = false;
      ctx.drawImage(p, 0, 0, p.width * (p.cell || 1), p.height * (p.cell || 1));
      ctx.drawImage(edge, 0, 0);
    }
    var d = raf(draw); addEventListener('scroll', d, { passive: true }); addEventListener('resize', d);
  }

  /* ---------- voice: pixel equaliser and moving highlight ---------- */
  function voiceScene() {
    var cv = $('#eq'), kar = $('#karaoke'), ctx = cv.getContext('2d'), on = false, w, rows = 8, pitch = 10, t = 2;
    var words = kar.textContent.split(' ');
    kar.textContent = ''; words.forEach(function (wd, i) { var s = document.createElement('span'); s.textContent = wd; kar.appendChild(s); if (i < words.length - 1) kar.appendChild(document.createTextNode(' ')); });
    var spans = $$('span', kar), idx = -1;
    function size() { w = cv.clientWidth; cv.width = w; cv.height = rows * pitch; }
    function eq() {
      ctx.clearRect(0, 0, cv.width, cv.height);
      var n = Math.floor(w / pitch);
      for (var i = 0; i < n; i++) {
        var h = (Math.sin(t * 2.2 + i * .55) * .5 + .5) * (Math.sin(t * .9 + i * .21) * .35 + .65), lit = Math.round(h * rows);
        for (var j = 0; j < rows; j++) { ctx.fillStyle = j < lit ? (j > rows * .72 ? '#7be0b9' : ACC) : CELL; ctx.fillRect(i * pitch, (rows - 1 - j) * pitch, 8, 8); }
      }
    }
    function tick() { spans.forEach(function (s, i) { s.className = i === idx ? 'on' : i < idx ? 'done' : ''; }); }
    size(); eq();
    if (reduce) { idx = 3; tick(); return; }
    var timer, anim;
    function loop(ts) { t = ts / 1000; eq(); anim = requestAnimationFrame(loop); }
    visibility(cv, function (v) {
      if (v && !on) { on = true; anim = requestAnimationFrame(loop); timer = setInterval(function () { idx = (idx + 1) % (spans.length + 3); tick(); }, 360); }
      else if (!v && on) { on = false; cancelAnimationFrame(anim); clearInterval(timer); }
    });
    addEventListener('resize', function () { size(); eq(); });
  }

  /* ---------- result line: Original / Listen / Copy really work ---------- */
  var rcText = $('#rc-text'), rcOrig = $('#rc-orig'), rcListen = $('#rc-listen'), rcCopy = $('#rc-copy');
  function flash(btn, msg) {
    var old = btn.dataset.label || btn.textContent; btn.dataset.label = old; btn.textContent = msg;
    clearTimeout(btn._t); btn._t = setTimeout(function () { btn.textContent = old; }, 1400);
  }
  rcOrig.addEventListener('click', function () {
    var on = rcOrig.getAttribute('aria-pressed') !== 'true';
    rcOrig.setAttribute('aria-pressed', on);
    rcText.textContent = on ? rcText.dataset.es : rcText.dataset.en;
    rcText.lang = on ? 'fr' : 'en';
  });
  function copyText(text, btn) {
    function ok() { flash(btn, 'Copied'); }
    function fallback() {
      var ta = document.createElement('textarea'); ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); ok(); } catch (e) { flash(btn, 'Press Ctrl+C'); }
      document.body.removeChild(ta);
    }
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(ok, fallback); else fallback();
  }
  rcCopy.addEventListener('click', function () { copyText(rcText.textContent, rcCopy); });
  if ('speechSynthesis' in window) {
    rcListen.addEventListener('click', function () {
      var ss = speechSynthesis;
      if (ss.speaking) { ss.cancel(); rcListen.textContent = 'Listen'; return; }
      var u = new SpeechSynthesisUtterance(rcText.textContent);
      u.lang = rcText.lang === 'fr' ? 'fr-FR' : 'en-US';
      u.onend = u.onerror = function () { rcListen.textContent = 'Listen'; };
      rcListen.textContent = 'Stop';
      ss.speak(u);
    });
  } else { rcListen.hidden = true; }

  /* ---------- "Translate the page" sample: Original / Translated, swapped with a stepped scan ---------- */
  var mpH = $('#mp-h'), mpP = $('#mp-p'), sO = $('#seg-orig'), sT = $('#seg-tran'), swap = $('#swap');
  var copy = {
    orig: { lang: 'fr', h: 'Guide de voyage', p: 'Les prix <span class="lk">incluent la livraison</span> dans toute l’Europe. Les retours sont <b>gratuits pendant trente jours</b>.' },
    tran: { lang: 'en', h: 'Travel guide', p: 'Prices <span class="lk">include delivery</span> across Europe. Returns are <b>free for thirty days</b>.' }
  };
  function seg(which) {
    var c = copy[which];
    mpH.textContent = c.h; mpP.innerHTML = c.p; mpH.lang = mpP.lang = c.lang;
    sO.setAttribute('aria-pressed', which === 'orig'); sT.setAttribute('aria-pressed', which === 'tran');
    swap.classList.remove('px'); void swap.offsetWidth; swap.classList.add('px');
  }
  sO.addEventListener('click', function () { seg('orig'); });
  sT.addEventListener('click', function () { seg('tran'); });

  /* ---------- copy buttons for the extension-page addresses ---------- */
  $$('[data-copy]').forEach(function (b) { b.addEventListener('click', function () { copyText(b.dataset.copy, b); }); });

  /* ---------- use-case rows scan in as they arrive ---------- */
  var rows = $$('.rows li');
  if ('IntersectionObserver' in window && !reduce) {
    var io = new IntersectionObserver(function (es) { es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }); }, { threshold: .4 });
    rows.forEach(function (r) { io.observe(r); });
  } else rows.forEach(function (r) { r.classList.add('in'); });

  /* ---------- boot: canvas scenes draw text, so wait for the fonts ---------- */
  var fontsReady = document.fonts && document.fonts.load ? Promise.all([
    document.fonts.load('400 16px Newsreader'), document.fonts.load('500 12px "IBM Plex Mono"'), document.fonts.load('700 20px "Hanken Grotesk"')
  ]).catch(function () {}) : Promise.resolve();
  fontsReady.then(function () { openingScene(); signScene(); logoScene(); voiceScene(); });
})();
