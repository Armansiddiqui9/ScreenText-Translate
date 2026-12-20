async function T(qs, sl = 'auto', tl = 'en', fmt = 'html') {
  const p = new URLSearchParams(); qs.forEach((q) => p.append('q', q));
  const r = await fetch(`https://translate.googleapis.com/translate_a/t?client=gtx&sl=${sl}&tl=${tl}&dt=t&format=${fmt}`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: p.toString() });
  return r.json();
}
(async () => {
  const chars = ['\\', '^', '`', '|', '~', '{', '}', '[', ']', '%', '+', '#', '$', '@', '*', '_', '=', '/', '\t', ' ', '­', '​', ' ', '©', '™', '→', '•', '…', '¿', '¡', '“', '”', '‘', '’', '«', '»', '„', '—', '–', '―', '‐', '-', '&#92;'];
  const qs = chars.map((c) => 'La casa X' + c + 'Y es grande');
  const r = await T(qs, 'es', 'en');
  chars.forEach((c, i) => console.log(JSON.stringify(c).padEnd(10), JSON.stringify(r[i])));
})();
