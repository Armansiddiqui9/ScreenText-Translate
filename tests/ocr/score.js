'use strict';
// Scoring: character accuracy (order-independent, per expected paragraph) and paragraph structure
// (merged / split / missing / role) of OCR output against the ground truth.

const norm = (s) => s.normalize('NFC').toLowerCase().replace(/[“”„]/g, '"').replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim();
const words = (s) => norm(s).split(/\s+/).map((w) => w.replace(/[^\p{L}\p{N}]/gu, '')).filter(Boolean);

// semi-global Levenshtein: best match of pattern p anywhere inside text t (free start/end in t). Returns the edit count.
function semiGlobal(p, t) {
  const m = p.length, n = t.length;
  if (!m) return 0;
  let prev = new Int32Array(n + 1), cur = new Int32Array(n + 1); // prev[j] = cost for p[0..i) ending at t[j]
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    const pc = p.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const c = prev[j - 1] + (pc === t.charCodeAt(j - 1) ? 0 : 1);
      const d = prev[j] + 1, ins = cur[j - 1] + 1;
      cur[j] = c < d ? (c < ins ? c : ins) : (d < ins ? d : ins);
    }
    const tmp = prev; prev = cur; cur = tmp;
  }
  let best = Infinity;
  for (let j = 0; j <= n; j++) if (prev[j] < best) best = prev[j];
  return best;
}
function lev(a, b) {
  const m = a.length, n = b.length;
  if (!m) return n;
  let prev = new Int32Array(n + 1), cur = new Int32Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    for (let j = 1; j <= n; j++) {
      const c = prev[j - 1] + (a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1);
      cur[j] = Math.min(c, prev[j] + 1, cur[j - 1] + 1);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[n];
}

function score(truth, paras, maxChars) {
  const exp = truth.filter((t) => !t.optional);
  const ocrText = norm(paras.map((p) => p.text).join(' '));
  // ---- char accuracy
  let errs = 0, tot = 0;
  for (const e of exp) { const p = norm(e.text); errs += semiGlobal(p, ocrText); tot += p.length; }
  const acc = tot ? Math.max(0, 1 - errs / tot) : 1;

  // ---- paragraph structure: vote each OCR paragraph to expected paragraphs by unique words / bigrams
  const ew = exp.map((e) => words(e.text));
  const uni = new Map(), bi = new Map();
  const add = (m, k, i) => { if (!m.has(k)) m.set(k, new Set()); m.get(k).add(i); };
  ew.forEach((w, i) => { w.forEach((x, j) => { add(uni, x, i); if (j) add(bi, w[j - 1] + ' ' + x, i); }); });
  const votes = paras.map((p) => {
    const w = words(p.text), v = new Array(exp.length).fill(0);
    w.forEach((x, j) => {
      const u = uni.get(x);
      if (u && u.size === 1) { v[[...u][0]]++; return; }
      for (const k of [j ? w[j - 1] + ' ' + x : null, j + 1 < w.length ? x + ' ' + w[j + 1] : null]) {
        const b = k && bi.get(k);
        if (b && b.size === 1) { v[[...b][0]]++; return; }
      }
    });
    if (w.length <= 4 || v.every((x) => !x)) { // short turns ("—Sí."): whole-string similarity against short expected paragraphs
      const s = norm(p.text).replace(/[^\p{L}\p{N} ]/gu, '').trim();
      exp.forEach((e, i) => {
        const t = norm(e.text).replace(/[^\p{L}\p{N} ]/gu, '').trim();
        if (t.length <= 60 && s.length && Math.max(s.length, t.length) <= 70) {
          const dia = (x) => x.normalize('NFD').replace(/[̀-ͯ]/g, '');
          const sim = 1 - lev(dia(s), dia(t)) / Math.max(s.length, t.length);
          if (sim >= 0.7) v[i] += 2 + w.length;
        }
      });
    }
    return { v, n: w.length };
  });
  const sig = (v, n, e) => v >= 2 || (v >= 1 && n <= 4) || (v >= 1 && ew[e].length <= 3);
  const ocrOf = exp.map(() => []), expOf = paras.map(() => []);
  votes.forEach((o, pi) => o.v.forEach((v, ei) => { if (sig(v, o.n, ei)) { ocrOf[ei].push(pi); expOf[pi].push(ei); } }));
  let ok = 0, splits = 0, merges = 0, missing = 0;
  const bad = [];
  exp.forEach((e, ei) => {
    const os = ocrOf[ei];
    if (!os.length) { missing++; bad.push({ kind: 'missing', e: ei }); return; }
    if (os.length > 1 && !e.huge) { splits += os.length - 1; bad.push({ kind: 'split', e: ei, n: os.length }); }
    if (e.huge) { if (os.every((pi) => expOf[pi].length === 1) && !os.some((pi) => maxChars && paras[pi].text.length > maxChars * 1.15)) ok++; }
    else if (os.length === 1 && expOf[os[0]].length === 1) ok++;
  });
  paras.forEach((p, pi) => { if (expOf[pi].length > 1) { merges += expOf[pi].length - 1; bad.push({ kind: 'merge', o: pi, e: expOf[pi] }); } });
  // roles
  let roleTot = 0, roleOk = 0;
  exp.forEach((e, ei) => {
    if (e.role !== 'header' && e.role !== 'heading') return;
    roleTot++;
    const os = ocrOf[ei];
    if (os.length && os.some((pi) => paras[pi].role === e.role)) roleOk++;
    else if (os.length) bad.push({ kind: 'role', e: ei, want: e.role, got: os.map((pi) => paras[pi].role).join('/') });
  });
  // false header/heading: body expected but returned as header/heading
  let falseRole = 0;
  exp.forEach((e, ei) => { if (e.role === 'body' && ocrOf[ei].length && ocrOf[ei].every((pi) => paras[pi].role !== 'body' && expOf[pi].length === 1)) { falseRole++; bad.push({ kind: 'falseRole', e: ei, got: paras[ocrOf[ei][0]].role }); } });
  const maxLen = Math.max(0, ...paras.map((p) => p.text.length));
  const giant = maxChars ? paras.filter((p) => p.text.length > maxChars * 1.15).length : 0;
  return { acc, expN: exp.length, ok, splits, merges, missing, roleTot, roleOk, falseRole, maxLen, giant, nOcr: paras.length, bad, expTexts: exp.map((e) => e.text) };
}

module.exports = { score, norm };
