// protected tokens, mixed languages, dialogue markers against the REAL endpoint, through the real background.js
const { load } = require('./bgharness');
const x = load();
const esc = x.escHtml;
const tl = process.argv[2] || 'en';
const cases = [
  String.raw`Descarga el archivo C:\Usuarios\Juan\Documentos\informe_final.docx y ábrelo.`,
  'Escríbenos a soporte_tecnico@mi-empresa.co.uk, (www.mi-empresa.com), o a info@x.org.',
  'Visita https://ejemplo.com/a_b/c.html?x=1&y=2. Gracias.',
  'Ayer fui al mercado y compré manzanas y peras para toda la semana.',
  'Je ne sais pas ce que tu veux dire, mon ami, vraiment pas du tout.',
  'Ich habe keine Ahnung, wovon du sprichst, mein lieber Freund.',
  '— ¿Dónde vas? —preguntó él.',
  '— A casa —respondió ella.',
  '— Espera, voy contigo.',
  '«No lo sé», dijo Pedro.',
  '«¡Vamos!» gritó Juan.',
  '"Casa inteligente" es un término de moda.',
  '– Está bien.',
  '- Vale, de acuerdo.',
];
(async () => {
  const r = await x.translateTexts(cases.map(esc), 'auto', tl, 'html', 'high');
  if (!r.ok) return console.log(r);
  cases.forEach((c, i) => console.log(c, '\n   =>', r.translations[i]));
})();
