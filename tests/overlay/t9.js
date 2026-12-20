// dialogue sequences, several directions
const { load } = require('./bgharness');
const x = load();
const esc = x.escHtml;
const sets = {
  'es>de': ['— ¿Dónde vas? —preguntó él.', '— A casa —respondió ella.', '— Espera, voy contigo.', '— No hace falta.', '– ¡Qué tontería!', '«Está bien», murmuró.'],
  'es>fr': ['— ¿Dónde vas? —preguntó él.', '— A casa —respondió ella.', '— Espera, voy contigo.'],
  'en>es': ['"Where are you going?" he asked.', '"Home," she answered.', '"Wait, I\'m coming with you."', "'No need,' she said.", '“Fine,” he muttered.'],
  'en>fr': ['"Where are you going?" he asked.', '"Home," she answered.'],
  'fr>en': ['— Où vas-tu ? demanda-t-il.', '— À la maison, répondit-elle.', '« Attends, je viens avec toi. »', '- Non.'],
  'de>en': ['„Wohin gehst du?“, fragte er.', '„Nach Hause“, antwortete sie.', '»Warte, ich komme mit.«'],
  'ru>en': ['— Куда ты идёшь? — спросил он.', '— Домой, — ответила она.', '— Подожди, я с тобой.'],
};
(async () => {
  for (const [k, list] of Object.entries(sets)) {
    const [sl, tl] = k.split('>');
    const r = await x.translateTexts(list.map(esc), sl, tl, 'html', 'high');
    console.log('== ' + k);
    list.forEach((s, i) => console.log('  ' + s + '\n    => ' + r.translations[i]));
  }
})();
