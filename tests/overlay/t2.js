const { load } = require('./bgharness');
const x = load();
const esc = x.escHtml;
const tl = process.argv[2] || 'en';
const cases = {
  runon: 'ayer fui al mercado y compre manzanas peras y naranjas luego volvi a casa y cocine la cena para mis hijos que estaban muy cansados',
  caps: 'ATENCIÓN: PROHIBIDO EL PASO A PERSONAS NO AUTORIZADAS. GRACIAS POR SU COMPRENSIÓN.',
  mixed_fr: 'Je ne sais pas ce que tu veux dire.',
  mixed_de: 'Ich habe keine Ahnung, wovon du sprichst.',
  mixed_ja: '私は何も知りません。',
  emoji: 'Hola 😀 amigos, ¡qué buen día! 🌞🌞 Vamos a la playa ❤️',
  url: 'Visita https://www.ejemplo.com/ruta/pagina?id=42&x=1 o escribe a juan.perez@ejemplo.com para más información.',
  price: 'El precio es $1,299.99 (IVA incluido) hasta el 15/03/2024 a las 18:30.',
  date: 'La reunión será el 3 de marzo de 2025, a las 10:00 h, en la sala B-204.',
  noise: '| Ella caminó ~ por el parque ¦ y miró las flores | ,',
  lone: 'Casa',
  lone2: 'Salida',
  html: 'Usa la etiqueta <div> para crear un bloque y <b>negrita</b> para el énfasis.',
  amp: 'Tom & Jerry son amigos & vecinos. R&D es importante; AT&T también.',
  dlg1: '— ¿Dónde vas? —preguntó él.',
  dlg2: '— A casa —respondió ella.',
  dlg3: '— Espera, voy contigo.',
  q1: '«No lo sé», dijo Pedro.',
  q2: '"No quiero ir", dijo María.',
  q3: "'No me importa', dijo.",
  dash2: '– Está bien.',
};
(async () => {
  const keys = Object.keys(cases);
  const r = await x.translateTexts(keys.map((k) => esc(cases[k])), 'auto', tl, 'html', 'high');
  if (!r.ok) return console.log(r);
  keys.forEach((k, i) => console.log(k.padEnd(8), '|', cases[k], '\n        =>', r.translations[i]));
  console.log('detected', r.detected);
})();
