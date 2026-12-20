const { load } = require('./bgharness');
const x = load();
const T = [
  // [src, out, tl, expected]
  ['— A casa —respondió ella.', '&quot;Home,&quot; she answered.', 'en', '— Home —she answered.'],
  ['—A casa —respondió ella.', '&quot;Home,&quot; she answered.', 'en', '—Home —she answered.'],
  ['— Espera, voy contigo.', '&quot;Wait, I&#39;m coming with you.&quot;', 'en', '— Wait, I&#39;m coming with you.'],
  ['— Espera, voy contigo.', 'Wait, I&#39;m coming with you.', 'en', '— Wait, I&#39;m coming with you.'],
  ['– Está bien.', '- Alright.', 'en', '– Alright.'],
  ['— Hola.', '――Hello.', 'en', '— Hello.'],
  ['<a i="0">— Hola</a> <a i="1">amigo</a>', '<a i="0">Hello</a> <a i="1">friend</a>', 'en', '<a i="0">— Hello</a> <a i="1">friend</a>'],
  ['«No lo sé», dijo Pedro.', 'I don&#39;t know, said Peter.', 'en', '«I don&#39;t know,» said Peter.'],
  ['«¡Vamos!» gritó Juan.', 'Let&#39;s go! shouted Juan.', 'en', '«Let&#39;s go!» shouted Juan.'],
  ['"Casa inteligente" es un término.', 'Smart home is a term.', 'en', 'Smart home is a term.'],
  ['"Ven aquí."', 'Come here.', 'en', '&quot;Come here.&quot;'],
  ['«Ven aquí».', 'Come here.', 'ja', '「Come here.」'],
  ['— Ven.', '&quot;来て。&quot;', 'ja', '&quot;来て。&quot;'],
  ['- Vale, de acuerdo.', 'Okay, okay.', 'en', '- Okay, okay.'],
  ['-vale', 'ok', 'en', 'ok'],
  ['Hola', 'Hello', 'en', 'Hello'],
];
let bad = 0;
for (const [s, o, tl, want] of T) {
  const got = x.fixDialogueLead(s, o, tl);
  const ok = got === want; if (!ok) bad++;
  console.log(ok ? 'ok  ' : 'FAIL', JSON.stringify(s), '+', JSON.stringify(o), '->', JSON.stringify(got), ok ? '' : ' want ' + JSON.stringify(want));
}
// protect/restore round trip
const frags = ['Visita <a i="0">www.ejemplo.com/ruta</a>, o escribe a x@y.org.', String.raw`Abre C:\Dir\f.txt ahora`, 'sin nada'];
for (const f of frags) { const p = x.protectFrag(f); console.log(JSON.stringify(p.s), p.toks.map((t) => t.text)); }
process.exit(bad ? 1 : 0);
