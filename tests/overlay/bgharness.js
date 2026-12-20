// Dev-only: loads the real background.js in a vm with a stubbed chrome and exposes its translation internals.
const vm = require('vm'), fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..', '..');
function load(extra = {}) {
  const store = {};
  const noop = () => {};
  const ev = { addListener: noop };
  const chrome = {
    runtime: { onMessage: ev, onInstalled: ev, sendMessage: () => Promise.resolve(), getURL: (p) => p, getContexts: async () => [] },
    storage: {
      local: { get: async (k) => (k === null ? { ...store } : k ? { [k]: store[k] } : {}), set: async (o) => Object.assign(store, o), remove: async () => {} },
      session: { get: async () => ({}), set: async () => {}, remove: async () => ({}), setAccessLevel: noop },
      onChanged: ev
    },
    tabs: { onUpdated: ev, onRemoved: ev, onActivated: ev, get: async () => ({}), query: async () => [] },
    action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
    contextMenus: { onClicked: ev, create: noop, removeAll: (f) => f && f() },
    commands: { onCommand: ev },
    // stand-in for Chrome's offline detector (stop-word counting): enough for the mixed-language test, NOT the real thing
    i18n: {
      getUILanguage: () => 'en',
      detectLanguage: (t, cb) => {
        const W = { es: 'el la los las de que y en un una es por con para no se su al lo como más pero', fr: 'le la les des que et en un une est pour avec ne pas se sa au ce mais vous nous', de: 'der die das und ist nicht ich du mit für ein eine zu den von auch sich aber', en: 'the and is of to in that it for with as was on are this but not you' };
        const ws = t.toLowerCase().split(/[^\p{L}]+/u);
        let best = null, bs = 0, tot = 0;
        for (const [l, s] of Object.entries(W)) { const set = new Set(s.split(' ')); const n = ws.filter((w) => set.has(w)).length; tot += n; if (n > bs) { bs = n; best = l; } }
        cb({ isReliable: bs >= 2, languages: best ? [{ language: best, percentage: Math.round((100 * bs) / Math.max(1, tot)) }] : [] });
      }
    },
    scripting: {}, offscreen: {}, webNavigation: { onCommitted: ev, onBeforeNavigate: ev }
  };
  const ctx = { chrome, console, fetch: (...a) => (extra.fetch || fetch)(...a), URL, URLSearchParams, AbortSignal, setTimeout, clearTimeout, Promise, importScripts: (f) => vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), ctx), Math, Date, JSON, Map, Set, WeakMap, Array, Object, String, Number, RegExp, Error, parseFloat, parseInt, encodeURIComponent };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  let src = fs.readFileSync(path.join(root, 'background.js'), 'utf8');
  src += '\n;globalThis.__x = { translateTexts, cleanFrag, parsePacked, translatePacked, splitHtml, escHtml, anchorSig, fixDialogueLead, protectFrag, restoreFrag, looksUntranslated };';
  vm.runInContext(src, ctx, { filename: 'background.js' });
  return ctx.__x;
}
module.exports = { load };
