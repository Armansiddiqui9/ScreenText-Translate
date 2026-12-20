const { load } = require('./bgharness');
const x = load();
(async () => {
  const r = await x.translateTexts(['Hola, ¿cómo estás?', '— No lo sé —dijo ella.'], 'auto', 'en', 'html', 'high');
  console.log(JSON.stringify(r));
})();
