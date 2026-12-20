// very long paragraphs, anchors, RTL/CJK targets through the real packing code and the real endpoint
const { load } = require('./bgharness');
const x = load();
const esc = x.escHtml;
const sents = ['El gato negro saltó sobre la mesa de la cocina.', 'Mañana iremos al mercado para comprar frutas y verduras frescas.', 'No sé qué decirte, pero creo que tienes razón.', 'La reunión de la empresa empezará a las diez en punto.'];
let long = '';
for (let i = 0; long.length < 6200; i++) long += sents[i % 4] + ' ';
let noPunct = '';
for (let i = 0; noPunct.length < 4600; i++) noPunct += sents[i % 4].replace(/[.,]/g, '').toLowerCase() + ' ';
(async () => {
  for (const tl of ['en', 'ar', 'zh-CN']) {
    const t0 = Date.now();
    const r = await x.translateTexts([esc(long.trim()), esc(noPunct.trim()), '<a i="0">Hola</a> <a i="1">mundo</a>, ¿qué tal?<br>Muy <a i="2">bien</a>.'], 'auto', tl, 'html', 'high');
    if (!r.ok) { console.log(tl, r); continue; }
    const [a, b, c] = r.translations;
    console.log(tl, (Date.now() - t0) + 'ms', 'long', long.length, '->', a.length, 'sentences:', (a.match(/[.。]/g) || []).length, '| nopunct', noPunct.length, '->', b.length);
    console.log('  head:', a.slice(0, 90), '\n  tail:', a.slice(-80));
    console.log('  nopunct head:', b.slice(0, 100));
    console.log('  anchors:', c);
  }
})();
