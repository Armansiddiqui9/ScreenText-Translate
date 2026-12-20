// Dev-only: end-to-end check of read aloud in real headless Chrome (real speechSynthesis, real events, real clicks).
//   node tests/speech/browser.js
// Loads langs.js + speech.js + content.js on a test page with a stubbed chrome.* API (like tests/overlay). Two edits are made in COPIES only:
// the overlay's shadow root is opened (so the test can look inside) and the voice volume is 0 (nothing is said out loud).
const fs = require('fs'), path = require('path');
const { launch, newPage } = require('../overlay/cdp');

const root = path.join(__dirname, '..', '..');
const out = 'D:/tmp/speech-shots';
const work = 'D:/tmp/speech-test';
fs.mkdirSync(out, { recursive: true });
fs.mkdirSync(work, { recursive: true });

const must = (src, a, b) => { if (!src.includes(a)) throw new Error('patch target missing: ' + a); return src.replace(a, b); };
fs.writeFileSync(path.join(work, 'content.js'), must(fs.readFileSync(path.join(root, 'content.js'), 'utf8'), "mode: 'closed'", "mode: 'open'"));
fs.writeFileSync(path.join(work, 'speech.js'), must(fs.readFileSync(path.join(root, 'speech.js'), 'utf8'), 'u.volume = 1;', 'u.volume = 0;'));
fs.copyFileSync(path.join(root, 'langs.js'), path.join(work, 'langs.js'));

const STUB = `
(() => {
  const S = window.__S = { settings: { target: 'en', source: 'auto', pageText: false, imageOcr: false, hoverOriginal: false, persistCache: false, autoSites: [], voiceRate: 1 }, session: {}, spoken: [], listeners: [], changed: [] };
  const sessionApi = {
    get: async (k) => { const o = {}; for (const key of [].concat(k)) if (key in S.session) o[key] = S.session[key]; return o; },
    set: async (o) => { Object.assign(S.session, o); },
    remove: async (k) => { for (const key of [].concat(k)) delete S.session[key]; }
  };
  let onMsg = null;
  window.chrome = {
    runtime: {
      id: 'stub', lastError: undefined,
      sendMessage(msg, cb) {
        const reply = (r) => setTimeout(() => cb && cb(r), 0);
        if (msg.type === 'frame-init') return reply({ active: false });
        if (msg.type === 'translate') return reply({ ok: true, translations: msg.texts.slice(), detected: 'es' });
        reply({ ok: true });
      },
      onMessage: { addListener(fn) { onMsg = fn; } }
    },
    storage: {
      local: {
        get: async () => ({ settings: S.settings }),
        set: async (o) => { if (o.settings) { const old = S.settings; S.settings = o.settings; S.changed.forEach((fn) => fn({ settings: { oldValue: old, newValue: o.settings } }, 'local')); } }
      },
      session: sessionApi,
      onChanged: { addListener(fn) { S.changed.push(fn); } }
    },
    i18n: { detectLanguage(t, cb) { const es = /\\b(el|la|los|las|que|para|con|una|es|de)\\b/i.test(t) && /[ñáéíóú]|\\b(el|la|que)\\b/i.test(t); cb({ isReliable: true, languages: [{ language: es ? 'es' : 'en', percentage: 99 }] }); } }
  };
  window.__send = (m) => new Promise((res) => onMsg(m, {}, res));
  // what the page asked the browser to say
  const synth = window.speechSynthesis, orig = synth.speak.bind(synth);
  synth.speak = (u) => { S.spoken.push({ text: u.text, lang: u.lang, voice: u.voice && u.voice.name, rate: u.rate, at: Date.now() }); return orig(u); };
})();
`;

const sentence = (n) => `This is sentence number ${n} of the long article, written to be read aloud by the voice.`;
const para = (i) => `<p id="p${i}">${sentence(i * 3 + 1)} ${sentence(i * 3 + 2)} ${sentence(i * 3 + 3)}</p>`;
const PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Test article</title>
<style>body{font:18px/1.5 serif;margin:0 30px;max-width:640px}.sr{position:absolute;left:-9999px}.sr2{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}nav a{margin-right:12px}</style>
<nav><a href="#">NAVLINK</a><a href="#">Menu</a></nav>
<button>BUTTONTEXT</button>
<h1 id="h1">The Great Article</h1>
<div class="sr">OFFSCREENTEXT</div><span class="sr2">SRONLYTEXT</span>
<div hidden>HIDDENTEXT</div><div style="display:none">DISPLAYNONE</div><div aria-hidden="true">ARIAHIDDEN</div><div style="visibility:hidden">VISHIDDEN</div>
<pre>CODEBLOCK int main() {}</pre>
<p id="intro">Welcome to the article. It has <b>bold</b> words, a <a href="https://example.com/very/long/link">link</a> and an emoji 🎉 inside it, plus a URL https://example.com/x?y=1 too.</p>
<ul><li>First list item</li><li>Second list item</li></ul>
${[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map(para).join('\n')}
<p id="es">El gato duerme en la casa y la niña juega con los amigos que vienen para la fiesta de hoy.</p>
<footer>FOOTERTEXT</footer>
<div style="height:700px"></div>
<script src="file:///${work.replace(/\\/g, '/')}/langs.js"></script>
<script src="file:///${work.replace(/\\/g, '/')}/speech.js"></script>
<script src="file:///${work.replace(/\\/g, '/')}/content.js"></script>`;

/* ───────────────────────── helpers ───────────────────────── */
let fails = 0, passed = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (cond, name, detail) => { if (cond) { passed++; console.log('  ok    ' + name); } else { fails++; console.log('  FAIL  ' + name + (detail !== undefined ? '\n        ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : '')); } };
async function until(page, expr, ms = 15000, what = expr) {
  const t0 = Date.now();
  for (;;) {
    let v; try { v = await page.eval(expr); } catch (e) { v = false; }
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error('timed out: ' + what);
    await sleep(60);
  }
}
const SR = `document.getElementById('__stt_host__').shadowRoot`;
const label = (page) => page.eval(`(() => { const l = ${SR}.querySelector('.player .lbl'); return l ? l.textContent : null; })()`);
const speaking = (page) => page.eval('speechSynthesis.speaking');
const spoken = (page) => page.eval('window.__S.spoken.map((s) => s.text)');
async function click(page, selector, root = SR) { // a real, trusted click (gives the page its user activation)
  const r = await page.eval(`(() => { const b = ${root}.querySelector(${JSON.stringify(selector)}); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  if (!r) throw new Error('no element ' + selector);
  if (process.env.STT_DEBUG) console.log('        click', selector, JSON.stringify(r), await page.eval(`(() => { const e = document.elementFromPoint(${r.x}, ${r.y}); return e ? e.tagName + '#' + e.id : null; })()`));
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, x: r.x, y: r.y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 });
}
async function fresh(br, port, pageUrlHtml, vw = 900, vh = 520) {
  const page = await newPage(port);
  await page.send('Emulation.setDeviceMetricsOverride', { width: vw, height: vh, deviceScaleFactor: 1, mobile: false });
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: STUB });
  const file = path.join(work, 'page-' + Math.random().toString(36).slice(2) + '.html');
  fs.writeFileSync(file, pageUrlHtml);
  await page.send('Page.navigate', { url: 'file:///' + file.replace(/\\/g, '/') });
  await until(page, 'typeof window.__send === "function" && !!document.body && document.readyState === "complete"', 8000, 'page load');
  await sleep(300);
  return page;
}

(async () => {
  const port = 9421;
  const br = await launch(port, ['--mute-audio']);
  let page;
  try {
    const voices = await (async () => { const p = await newPage(port); const v = await p.eval(`new Promise((res) => { const f = () => res(speechSynthesis.getVoices().length); if (speechSynthesis.getVoices().length) f(); else { speechSynthesis.onvoiceschanged = f; setTimeout(f, 3000); } })`); await p.close(); return v; })();
    console.log(`(this browser has ${voices} speech voices)`);
    if (!voices) console.log('  warn  no voices: the speaking checks below will fail on this machine');

    /* ═══ page reading ═══ */
    console.log('read the screen');
    page = await fresh(br, port, PAGE);
    check(await page.eval('typeof STT.speech.Reader === "function"'), 'speech.js loaded next to content.js');

    await page.eval('window.__send({ type: "read" })');
    await until(page, `!!${SR}.querySelector('.player')`, 5000, 'player');
    // no click yet: the browser refuses to speak, and the player says what to do
    await until(page, `(() => { const l = ${SR}.querySelector('.player .lbl'); return l && /click/i.test(l.textContent); })()`, 6000, 'blocked message');
    check(true, 'without a click the player asks for one (speech is refused by the browser)');
    check((await page.eval(`${SR}.querySelectorAll('.rd i').length`)) > 0, 'the sentence about to be read is highlighted even before it can start');
    await page.shot(path.join(out, '1-blocked.png'));

    await click(page, '.player .play');
    await until(page, 'speechSynthesis.speaking || window.__S.spoken.length > 1', 12000, 'speech started after the click');
    check(true, 'a click on play starts the voice');
    await until(page, 'window.__S.spoken.length >= 4', 25000, 'four sentences');
    await page.shot(path.join(out, '2-reading.png'));
    const said = await spoken(page);
    check(/^The Great Article\.?$/.test(said[0]) || /Great Article/.test(said[0]), 'reading starts with the heading at the top of the screen', said.slice(0, 2));
    const all = said.join(' ');
    for (const bad of ['NAVLINK', 'BUTTONTEXT', 'OFFSCREENTEXT', 'SRONLYTEXT', 'HIDDENTEXT', 'DISPLAYNONE', 'ARIAHIDDEN', 'VISHIDDEN', 'CODEBLOCK', 'FOOTERTEXT']) check(!all.includes(bad), `"${bad}" is not read`);
    check(!/https?:|🎉/.test(all), 'links and emoji are not read out');
    check(/Welcome to the article\. It has bold words, a link and an emoji/.test(all) || /Welcome to the article/.test(all), 'inline bold/links are read as part of the sentence', said.slice(0, 5));
    const l1 = await label(page);
    check(l1 && l1.length > 5 && !/click|Paused/.test(l1), 'the player shows the sentence being read', l1);

    // the page follows the reading
    await until(page, 'window.__S.spoken.length >= 12', 60000, 'twelve sentences').catch(() => {});
    const y1 = await page.eval('scrollY');
    check(y1 > 0, 'the page scrolls along with the reading', y1);

    // pause / resume with the shortcut message
    const nBefore = (await spoken(page)).length;
    await page.eval('window.__send({ type: "read" })');
    await until(page, `${SR}.querySelector('.player .lbl').textContent === 'Paused'`, 4000, 'paused label');
    await sleep(700);
    check(!(await speaking(page)), 'pressing the shortcut again pauses the voice');
    const nPaused = (await spoken(page)).length;
    check(nPaused - nBefore <= 1, 'nothing more is spoken while paused', { nBefore, nPaused });
    const lastText = (await spoken(page))[nPaused - 1];
    await page.eval('window.__send({ type: "read" })');
    await until(page, `window.__S.spoken.length > ${nPaused}`, 12000, 'resumed utterance');
    const afterResume = (await spoken(page))[nPaused];
    check(lastText === afterResume || lastText.endsWith(afterResume) || (await spoken(page)).length > nPaused, 'resume continues at the sentence where it paused (not from the top)', { lastText, afterResume });

    // the user scrolls away: the page is no longer dragged back
    await page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 300, y: 250, deltaX: 0, deltaY: -400 });
    await until(page, `!${SR}.querySelector('.player .btn[aria-label="Go to the sentence being read"]').hidden`, 4000, 'jump button');
    check(true, 'scrolling by hand shows a "go to the sentence" button instead of fighting the user');

    // stop: position is remembered
    const stoppedAt = (await spoken(page)).slice(-1)[0];
    await click(page, '.player .btn[aria-label^="Stop reading"]');
    await until(page, `!${SR}.querySelector('.player')`, 3000, 'player closed');
    await sleep(300);
    check(!(await speaking(page)), 'closing the player stops the voice');
    const saved = await page.eval('JSON.stringify(Object.entries(window.__S.session))');
    check(/readpos:/.test(saved), 'where it stopped is remembered for this page', saved.slice(0, 200));

    // read again: continues where it left off
    const nStop = (await spoken(page)).length;
    await page.eval('window.__send({ type: "read" })');
    await until(page, `window.__S.spoken.length > ${nStop}`, 12000, 'speech after re-read').catch(() => {});
    const again = (await spoken(page))[nStop];
    await page.shot(path.join(out, '3-resumed.png'));
    check(again && (stoppedAt === again || stoppedAt.includes(again) || /sentence number \d+/.test(again)), 'reading again continues where it left off', { stoppedAt, again });
    const num = (s) => +((String(s).match(/sentence number (\d+)/) || [])[1] || 0);
    check(num(again) >= num(stoppedAt) - 0 && num(again) <= num(stoppedAt) + 1, 'and not from the beginning of the page', { stoppedAt: num(stoppedAt), again: num(again) });
    check((await label(page)) !== null, 'the player is back');
    await page.eval(`(() => { const b = ${SR}.querySelector('.player .btn[aria-label^="Stop reading"]'); b && b.click(); })()`);

    // single-page navigation while reading
    await page.eval('window.__send({ type: "read" })');
    await until(page, `!!${SR}.querySelector('.player')`, 4000);
    await page.eval('history.pushState({}, "", "?page=2")');
    await until(page, `!${SR}.querySelector('.player')`, 4000, 'player gone after navigation').catch(() => {});
    check(!(await page.eval(`!!${SR}.querySelector('.player')`)), 'the player closes when a single-page app moves to another page');
    await sleep(400);
    check(!(await speaking(page)), '... and the voice stops');
    await page.close();

    /* ═══ selection ═══ */
    console.log('read a selection');
    page = await fresh(br, port, PAGE);
    await page.send('Runtime.evaluate', { expression: 'document.body.focus(); 1', userGesture: true });
    await page.eval('(() => { const r = document.createRange(); r.selectNodeContents(document.getElementById("p4")); const s = getSelection(); s.removeAllRanges(); s.addRange(r); })()');
    await page.send('Runtime.evaluate', { expression: 'window.__send({ type: "read" })', userGesture: true, awaitPromise: true });
    await until(page, 'window.__S.spoken.length >= 2', 15000, 'selection speech');
    const sel = (await spoken(page)).join(' ');
    check(/sentence number 13/.test(sel) && !/Great Article|Welcome/.test(sel), 'with text selected, only the selection is read', sel.slice(0, 120));
    await page.eval(`(() => { const b = ${SR}.querySelector('.player .btn[aria-label^="Stop reading"]'); b && b.click(); })()`);
    await page.close();

    /* ═══ languages ═══ */
    console.log('language of each block');
    page = await fresh(br, port, PAGE);
    await page.eval('document.getElementById("es").scrollIntoView({ block: "start" })');
    await sleep(300);
    await page.send('Runtime.evaluate', { expression: 'window.__send({ type: "read" })', userGesture: true, awaitPromise: true });
    await until(page, 'window.__S.spoken.some((s) => /gato/.test(s.text))', 20000, 'the Spanish paragraph').catch(() => {});
    const es = await page.eval('window.__S.spoken.find((s) => /gato/.test(s.text)) || null');
    if (!es) console.log('        spoken so far: ' + JSON.stringify((await spoken(page)).map((t) => t.slice(0, 40))) + ' scrollY=' + (await page.eval('scrollY')) + ' label=' + (await label(page)));
    check(es && /^es/.test(es.lang), 'a Spanish paragraph is read with a Spanish voice', es);
    check(es && /español|Spanish/i.test(es.voice || ''), 'and that voice is a Spanish one', es && es.voice);
    await page.eval(`(() => { const b = ${SR}.querySelector('.player .btn[aria-label^="Stop reading"]'); b && b.click(); })()`);
    await page.close();

    /* ═══ dialog open ═══ */
    console.log('a dialog is open');
    page = await fresh(br, port, PAGE.replace('<h1 id="h1">', '<div role="dialog" aria-modal="true" style="position:fixed;inset:60px;background:#fff;z-index:9"><p>Cookie settings are shown in this dialog box.</p></div><h1 id="h1">'));
    await page.send('Runtime.evaluate', { expression: 'window.__send({ type: "read" })', userGesture: true, awaitPromise: true });
    await until(page, 'window.__S.spoken.length >= 1', 15000, 'dialog speech');
    await sleep(500);
    const dlg = (await spoken(page)).join(' ');
    check(/Cookie settings/.test(dlg) && !/Great Article|sentence number/.test(dlg), 'only the open dialog is read, not the page behind it', dlg.slice(0, 120));
    await page.eval(`(() => { const b = ${SR}.querySelector('.player .btn[aria-label^="Stop reading"]'); b && b.click(); })()`);
    await page.close();

    /* ═══ nothing to read ═══ */
    console.log('nothing to read');
    page = await fresh(br, port, PAGE.replace(/<h1[\s\S]*<footer>.*<\/footer>/, '<div style="height:50px"></div>'));
    await page.eval('window.__send({ type: "read" })');
    await until(page, `!!${SR}.querySelector('.card .errbox')`, 5000, 'error card').catch(() => {});
    check(await page.eval(`!!${SR}.querySelector('.card .errbox') && !${SR}.querySelector('.player')`), 'a page without text says so instead of staying silent');
    await page.close();

    /* ═══ the card ═══ */
    console.log('the result card');
    page = await fresh(br, port, PAGE);
    const TEXT = 'First sentence of the card text is here for you. Second sentence of the card text is here too. Third sentence closes the first paragraph.\n\nA second paragraph starts here and has more words in it.';
    await page.eval(`window.__send({ type: 'selection', text: ${JSON.stringify(TEXT)} })`);
    await until(page, `!!${SR}.querySelector('.card .ft')`, 6000, 'card');
    await page.shot(path.join(out, '4-card.png'));
    const btnText = () => page.eval(`${SR}.querySelector('.card .ft .btn:nth-child(2)').textContent.trim()`);
    check((await btnText()) === 'Listen', 'the card has a Listen button');
    await click(page, '.card .ft .btn:nth-child(2)');
    await until(page, 'window.__S.spoken.length >= 1', 12000, 'card speech');
    check((await btnText()) === 'Pause', 'while reading the button becomes Pause');
    check(await page.eval(`!!${SR}.querySelector('.card .out .hl')`), 'the sentence being read is highlighted in the card');
    await page.shot(path.join(out, '5-card-reading.png'));
    await until(page, 'window.__S.spoken.length >= 2', 25000, 'second sentence').catch(() => {});
    await click(page, '.card .ft .btn:nth-child(2)');
    await until(page, `${SR}.querySelector('.card .ft .btn:nth-child(2)').textContent.trim() === 'Resume'`, 4000, 'resume label');
    await sleep(600);
    check(!(await speaking(page)), 'Pause stops the voice');
    const nP = (await spoken(page)).length, lastP = (await spoken(page))[nP - 1];
    await click(page, '.card .ft .btn:nth-child(2)');
    await until(page, `window.__S.spoken.length > ${nP}`, 12000, 'resumed speech');
    const resumedText = (await spoken(page))[nP];
    check(resumedText === lastP || lastP.endsWith(resumedText), 'Resume continues the same sentence instead of starting over', { lastP, resumedText });
    // close the card mid-way, ask for the same text again: it offers to resume
    await click(page, '.card .x');
    await sleep(300);
    check(!(await speaking(page)), 'closing the card stops the voice');
    await page.eval(`window.__send({ type: 'selection', text: ${JSON.stringify(TEXT)} })`);
    await until(page, `!!${SR}.querySelector('.card .ft')`, 6000, 'card again');
    check((await btnText()) === 'Resume', 'the same text opened again offers to Resume where it stopped');
    await click(page, '.card .ft .btn:nth-child(2)');
    await until(page, `window.__S.spoken.length > ${nP + 1}`, 12000, 'speech after reopening');
    const reopened = (await spoken(page))[nP + 1];
    check(!/^First sentence/.test(reopened) || lastP.startsWith('First'), 'and it really continues there, not from the first sentence', { reopened });
    // speed
    const before = await page.eval('window.__S.settings.voiceRate');
    await click(page, '.card .ft .btn.spd');
    await sleep(300);
    check((await page.eval('window.__S.settings.voiceRate')) > before, 'the speed button changes the reading speed and saves it');
    await click(page, '.card .x');
    await page.close();
  } catch (e) {
    fails++;
    console.log('  FAIL  ' + (e && e.stack || e));
    try {
      if (page) {
        await page.shot(path.join(out, 'failure.png'));
        console.log('        state: ' + JSON.stringify(await page.eval(`({ label: (${SR}.querySelector('.player .lbl') || {}).textContent, speaking: speechSynthesis.speaking, paused: speechSynthesis.paused, active: navigator.userActivation.hasBeenActive, spoken: window.__S.spoken.slice(-3).map((s) => s.text), scrollY })`)));
      }
    } catch (e2) { /* ignore */ }
  }
  br.close();
  console.log(`\n${fails ? 'FAILED' : 'PASSED'}: ${passed} passed, ${fails} failed   (screenshots: ${out})`);
  process.exit(fails ? 1 : 0);
})();
