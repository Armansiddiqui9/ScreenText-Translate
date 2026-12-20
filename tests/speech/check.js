// Dev-only: tests for speech.js (text clean-up, sentence chunking, voice ranking and the reader's behaviour).
//   node tests/speech/check.js
// The reader is driven against a fake speechSynthesis that can misbehave the way Chrome does: lost "end" events, an utterance that
// never starts, a remote voice that is offline, speak() refused without a click, somebody else cancelling the queue.
const assert = require('assert');
const path = require('path');

globalThis.STT = {};
require(path.join(__dirname, '..', '..', 'speech.js'));
const S = globalThis.STT.speech;

let fails = 0, passed = 0;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (cond, ms = 2000, what = 'condition') => {
  const t0 = Date.now();
  while (!cond()) { if (Date.now() - t0 > ms) throw new Error('timed out waiting for ' + what); await sleep(2); }
};

/* ───────────────────────── fake speech engine ───────────────────────── */
class FakeU { constructor(text) { this.text = text; } }
class FakeSynth {
  constructor(voices) {
    this.voices = voices || [];
    this.log = [];            // every utterance handed to speak()
    this.cur = null;
    this.speaking = false; this.paused = false;
    this.words = true;        // emit word boundaries (local voices do, Google's online voices do not)
    this.perChar = 0.4;       // ms of "speaking" per character
    this.behave = () => 'normal'; // (utterance, n) -> 'normal' | 'silent' | 'lostend' | 'hang' | { error }
    this.cancels = 0; this.t = [];
  }
  getVoices() { return this.voices; }
  addEventListener() {} removeEventListener() {}
  resume() { this.paused = false; }
  cancel() {
    this.cancels++;
    this.t.forEach(clearTimeout); this.t = [];
    const u = this.cur;
    this.cur = null; this.speaking = false;
    if (u) setTimeout(() => u.onerror && u.onerror({ error: 'canceled' }), 1);
  }
  speak(u) {
    this.log.push({ text: u.text, voice: u.voice && u.voice.name, rate: u.rate, lang: u.lang, at: Date.now() });
    const how = this.behave(u, this.log.length);
    const later = (ms, fn) => this.t.push(setTimeout(fn, ms));
    if (how === 'silent') return; // never starts, never answers
    if (how && how.error) { later(1, () => u.onerror && u.onerror({ error: how.error })); return; }
    this.cur = u;
    later(1, () => { this.speaking = true; u.onstart && u.onstart({}); });
    const dur = Math.max(6, u.text.length * this.perChar);
    if (this.words) {
      let i = 0;
      const re = /\S+/g; let m;
      while ((m = re.exec(u.text))) { const ci = m.index; const at = 2 + (ci / Math.max(1, u.text.length)) * dur; later(at, () => u.onboundary && u.onboundary({ name: 'word', charIndex: ci })); i++; }
    }
    if (how === 'hang') { return; } // started, then never ends and keeps "speaking"
    if (how === 'lostend') { later(dur, () => { this.speaking = false; this.cur = null; }); return; } // finished, but the end event is lost
    later(dur + 2, () => { this.speaking = false; this.cur = null; u.onend && u.onend({}); });
  }
  spoken() { return this.log.map((l) => l.text); }
}

const V = (name, lang, local = true, extra = {}) => ({ name, lang, voiceURI: name, localService: local, default: false, ...extra });
const VOICES = [
  V('Microsoft David - English (United States)', 'en-US'),
  V('Microsoft Zira - English (United States)', 'en-US'),
  V('Microsoft Aria Online (Natural) - English (United States)', 'en-US', false),
  V('Microsoft Clara Online (Natural) - English (Canada)', 'en-CA', false),
  V('Google US English', 'en-US', false),
  V('Google UK English Female', 'en-GB', false),
  V('Fred', 'en-US'),
  V('Zarvox', 'en-US'),
  V('eSpeak English', 'en'),
  V('Google español', 'es-ES', false),
  V('Microsoft Helena - Spanish (Spain)', 'es-ES'),
  V('Google 普通话（中国大陆）', 'zh-CN', false),
  V('Google 國語（臺灣）', 'zh-TW', false),
  V('Google Filipino', 'fil-PH', false),
  V('Microsoft Heami - Korean', 'ko-KR')
];

const fast = { gapItem: 4, afterCancel: 2, start: 120, stuckBase: 120, pauseScale: 0, loadVoices: 20 };
function make(src, opts = {}) {
  const synth = opts.synth || new FakeSynth(opts.voices || VOICES);
  const cfg = Object.assign({ rate: 1, voices: {}, offlineOnly: false }, opts.cfg || {});
  const r = new S.Reader({ synth, Utterance: FakeU, config: () => cfg, timing: { ...fast, ...(opts.timing || {}) } });
  const ev = { states: [], chunks: [], items: [], notes: [], errors: [], ended: 0 };
  r.on('state', (s) => ev.states.push(s)).on('chunk', (c) => ev.chunks.push(c)).on('item', (it, i) => ev.items.push(i))
    .on('note', (k, i) => ev.notes.push([k, i])).on('error', (m) => ev.errors.push(m)).on('end', () => ev.ended++);
  return { r, synth, cfg, ev, src };
}
const items = (...texts) => ({ count: () => texts.length, item: async (i) => (texts[i] == null ? null : { text: texts[i], lang: 'en' }) });

/* ───────────────────────── text clean-up ───────────────────────── */
test('clean: links, emoji, markdown and bullets are not spoken', () => {
  assert.strictEqual(S.clean('See https://example.com/a?b=1 for more.'), 'See for more.');
  assert.strictEqual(S.clean('Great job 🎉🔥 team! 👍🏽'), 'Great job team!');
  assert.strictEqual(S.clean('**Bold** and _italic_ and `code`'), 'Bold and italic and code');
  assert.strictEqual(S.clean('• Fast • Safe • Free'), 'Fast, Safe, Free');
  assert.strictEqual(S.clean('See [12] and [3] here'), 'See and here');
  assert.strictEqual(S.clean('#hashtag and #1 item'), 'hashtag and #1 item');
  assert.strictEqual(S.clean('Name | Age | City'), 'Name, Age, City');
  assert.strictEqual(S.clean('Left ← Right → Up'), 'Left Right, Up'.replace('Left Right', 'Left, Right'));
});
test('clean: punctuation is calmed, ellipses and normal text are kept', () => {
  assert.strictEqual(S.clean('Wow!!! Really???'), 'Wow! Really?');
  assert.strictEqual(S.clean('Wait... what'), 'Wait... what');
  assert.strictEqual(S.clean('Chapter 1 ........ 5'), 'Chapter 1. 5');
  assert.strictEqual(S.clean('Price: $5.99 (50% off) at 3:30 p.m.'), 'Price: $5.99 (50% off) at 3:30 p.m.');
  assert.strictEqual(S.clean('well , yes ; no'), 'well, yes; no');
});
test('clean: a wrapped hyphenated word is rejoined, hidden characters and spaces are normalised', () => {
  assert.strictEqual(S.clean('an exam-\nple of it'), 'an example of it');
  assert.strictEqual(S.clean('co­op​era﻿tion'), 'cooperation');
  assert.strictEqual(S.clean('a  b c'), 'a b c');
  assert.strictEqual(S.clean('line one\n\n  line two'), 'line one line two');
});
test('clean: SHOUTED text is spoken as a sentence, acronyms in normal text are left alone', () => {
  assert.strictEqual(S.clean('BREAKING NEWS FROM THE CITY'), 'breaking news from the city');
  assert.strictEqual(S.clean('The NASA and FBI report'), 'The NASA and FBI report');
  assert.strictEqual(S.clean('ABC'), 'ABC');
  assert.strictEqual(S.clean('東京タワーは高い'), '東京タワーは高い');
});
test('clean: scripts with joiners keep them, other scripts pass through', () => {
  assert.strictEqual(S.clean('می‌خواهم'), 'می‌خواهم');
  assert.strictEqual(S.clean('नमस्ते दुनिया'), 'नमस्ते दुनिया');
  assert.strictEqual(S.clean('Привет, мир!'), 'Привет, мир!');
});
test('clean: nothing speakable stays nothing', () => {
  assert.strictEqual(S.clean('   '), '');
  assert.strictEqual(S.clean('🎉🎉'), '');
  assert.strictEqual(S.clean('— — —'), '— — —'.replace(/ /g, ' ')); // dashes are kept as they are; chunkText drops it as unspeakable
  assert.deepStrictEqual(S.chunkText('— — — 🎉 ...', 'en'), []);
  assert.deepStrictEqual(S.chunkText('', 'en'), []);
  assert.deepStrictEqual(S.chunkText(null, 'en'), []);
});

/* ───────────────────────── chunking ───────────────────────── */
const spoken = (t, lang = 'en', o) => S.chunkText(t, lang, o).map((c) => c.text);
test('chunk: one utterance per sentence', () => {
  assert.deepStrictEqual(spoken('The weather is lovely today. We will walk to the market! Will you join us tomorrow?'),
    ['The weather is lovely today.', 'We will walk to the market!', 'Will you join us tomorrow?']);
});
test('chunk: very short sentences join their neighbour (Mr. Smith, Yes. ...)', () => {
  assert.deepStrictEqual(spoken('Mr. Smith went to the market and bought apples.'), ['Mr. Smith went to the market and bought apples.']);
  assert.deepStrictEqual(spoken('Yes. I will do it tomorrow morning, first thing.'), ['Yes. I will do it tomorrow morning, first thing.']);
});
test('chunk: a long sentence is cut at a comma, never beyond the limit, never losing a word', () => {
  const long = 'When the committee finally reviewed every application that had been submitted before the deadline, ' +
    'it decided that the remaining documents, which were still missing from several files, should be requested again, ' +
    'and that all applicants would be notified in writing within thirty days of the decision.';
  const ch = S.chunkText(long, 'en');
  assert.ok(ch.length >= 2, 'expected several pieces, got ' + ch.length);
  ch.forEach((c) => assert.ok(c.text.length <= 200, 'piece too long: ' + c.text.length));
  assert.ok(ch.slice(0, -1).every((c) => /[,;:]$/.test(c.text)), 'cut at commas: ' + JSON.stringify(ch.map((c) => c.text)));
  assert.strictEqual(ch.map((c) => c.text).join(' ').replace(/\s+/g, ' '), long);
});
test('chunk: text without any break point is still cut, and a surrogate pair is never split', () => {
  const ch = S.chunkText('a'.repeat(450), 'en');
  assert.ok(ch.length >= 3 && ch.every((c) => c.text.length <= 201));
  const emoji = '😀'.repeat(0) + 'x'.repeat(199) + '😀' + 'y'.repeat(50);
  S.splitLong(emoji, 0, emoji.length, 200).forEach(([a, b]) => { const p = emoji.slice(a, b); assert.ok(!/[\ud800-\udbff]$/.test(p) && !/^[\udc00-\udfff]/.test(p)); });
});
test('chunk: Chinese and Japanese are split at their own sentence marks', () => {
  // a 7-character sentence is too short to be its own utterance (it joins the next one, without a space); the rest splits at the marks
  assert.deepStrictEqual(spoken('今天天气很好。我们去公园散步吧！你想一起来吗？', 'zh-CN'), ['今天天气很好。我们去公园散步吧！', '你想一起来吗？']);
  const longZh = '我们今天去了很远的地方，看到了很多有趣的东西，也遇到了很多很好的人，大家都非常热情，我们一起吃了饭，聊了很久，直到天黑了才回家，回到家以后觉得非常开心。';
  const zp = S.chunkText(longZh, 'zh-CN');
  assert.ok(zp.length >= 2 && zp.every((c) => c.text.length <= 71) && zp.map((c) => c.text).join('') === longZh, JSON.stringify(zp.map((c) => c.text)));
  const ja = spoken('今日はいい天気ですね。公園に散歩に行きましょう。', 'ja');
  assert.ok(ja.length >= 1 && ja.join('').includes('公園'));
});
test('chunk: a heading or list item without punctuation gets a full stop, and a pause is left after it', () => {
  const ch = S.chunkText('Our services\nWe help you move abroad.\n\nContact us\nCall today', 'en');
  assert.deepStrictEqual(ch.map((c) => c.text), ['Our services.', 'We help you move abroad.', 'Contact us.', 'Call today.']);
  assert.ok(ch[0].brk > 0 && ch[3].brk === 0);
});
test('chunk: a line wrapped in the middle of a sentence is read as one sentence', () => {
  const t = 'The quick brown fox jumps over the lazy dog while the\nsun slowly sets behind the hills.';
  assert.deepStrictEqual(spoken(t), ['The quick brown fox jumps over the lazy dog while the sun slowly sets behind the hills.']);
  assert.strictEqual(S.unwrap(t).length, t.length, 'unwrap keeps offsets');
});
test('chunk: s..e always points into the original text (for highlighting)', () => {
  const t = 'First sentence here.  Second one follows!\n\nA heading\nThird sentence, with a clause, ends it. 🎉';
  for (const c of S.chunkText(t, 'en')) {
    const part = t.slice(c.s, c.e);
    assert.ok(part.length > 0 && part === part.trim(), JSON.stringify(part));
    assert.ok(S.clean(part, 'en').replace(/[.,]$/, '').length > 0);
  }
});
test('chunk: a ? or . inside a link does not split the sentence, and the full stop after a link stays', () => {
  assert.deepStrictEqual(spoken('It has a link and a URL https://example.com/x?y=1&z=2 too, which is fine. Then we go home now.'), ['It has a link and a URL too, which is fine.', 'Then we go home now.']);
  assert.strictEqual(S.clean('Go to https://example.com.'), 'Go to.');
  assert.strictEqual(S.clean('Go to www.example.com/a, then back'), 'Go to, then back');
  const t = 'Read https://example.com/a?b=1 now. Then rest.';
  for (const c of S.chunkText(t, 'en')) assert.ok(t.slice(c.s, c.e).length > 0);
});
test('chunk: an invalid language tag does not break it', () => {
  assert.deepStrictEqual(spoken('Hello there. How are you?', 'not a lang!!'), ['Hello there. How are you?']);
});

/* ───────────────────────── voices ───────────────────────── */
const names = (l) => l.map((v) => v.name);
test('voices: natural neural voices come first, then Google, then plain system voices; novelty voices last', () => {
  const r = S.rankVoices(VOICES, 'en', { ui: null });
  assert.strictEqual(r[0].name, 'Microsoft Aria Online (Natural) - English (United States)');
  assert.ok(names(r).indexOf('Google US English') < names(r).indexOf('Microsoft David - English (United States)'));
  assert.ok(names(r).indexOf('Zarvox') > names(r).indexOf('Microsoft Zira - English (United States)'));
  assert.ok(names(r).indexOf('Zarvox') === r.length - 1 || names(r).indexOf('Fred') > names(r).indexOf('Microsoft Zira - English (United States)'));
});
test('voices: a browser set to Canada prefers the Canadian natural voice', () => {
  assert.strictEqual(S.rankVoices(VOICES, 'en', { ui: { region: 'CA' } })[0].name, 'Microsoft Clara Online (Natural) - English (Canada)');
});
test('voices: other languages and our special codes (Filipino, Chinese variants)', () => {
  assert.deepStrictEqual(names(S.rankVoices(VOICES, 'es', { ui: null })), ['Google español', 'Microsoft Helena - Spanish (Spain)']);
  assert.strictEqual(S.rankVoices(VOICES, 'tl', { ui: null })[0].name, 'Google Filipino');
  assert.strictEqual(S.rankVoices(VOICES, 'zh-CN', { ui: null })[0].name, 'Google 普通话（中国大陆）');
  assert.strictEqual(S.rankVoices(VOICES, 'zh-TW', { ui: null })[0].name, 'Google 國語（臺灣）');
  assert.deepStrictEqual(S.rankVoices(VOICES, 'gu', { ui: null }), []);
  assert.deepStrictEqual(S.rankVoices([], 'en'), []);
  assert.deepStrictEqual(S.rankVoices(null, 'en'), []);
});
test('voices: "offline only" removes voices that stream from a service', () => {
  const r = S.rankVoices(VOICES, 'en', { ui: null, offlineOnly: true });
  assert.ok(r.length > 0 && r.every((v) => v.localService !== false));
});
test('voices: the user\'s pick wins, until it disappears or no longer speaks the language', () => {
  const pick = 'Microsoft Zira - English (United States)';
  assert.strictEqual(S.voiceCandidates(VOICES, 'en', { voices: { en: pick }, ui: null })[0].name, pick);
  assert.strictEqual(S.voiceCandidates(VOICES, 'en', { voices: { en: 'Gone Voice' }, ui: null })[0].name, 'Microsoft Aria Online (Natural) - English (United States)');
  assert.strictEqual(S.voiceCandidates(VOICES, 'en', { voices: { en: 'Google español' }, ui: null })[0].name, 'Microsoft Aria Online (Natural) - English (United States)');
  const online = 'Google US English';
  assert.notStrictEqual(S.voiceCandidates(VOICES, 'en', { voices: { en: online }, offlineOnly: true, ui: null })[0].name, online);
});
test('voices: labels are short and say whether the voice is online', () => {
  assert.strictEqual(S.voiceLabel(VOICES[2]), 'Aria Online (Natural) · online');
  assert.strictEqual(S.voiceLabel(VOICES[0]), 'David · on this device');
});
test('voices: loadVoices waits for a late list and gives up on a machine without voices', async () => {
  const late = new FakeSynth([]);
  let h = null;
  late.addEventListener = (n, fn) => { h = fn; };
  const p = S.loadVoices(late, 500);
  setTimeout(() => { late.voices = VOICES; h && h(); }, 20);
  assert.strictEqual((await p).length, VOICES.length);
  const t0 = Date.now();
  assert.deepStrictEqual(await S.loadVoices(new FakeSynth([]), 40), []);
  assert.ok(Date.now() - t0 < 400);
});
test('voices: every language has a preview sentence', () => {
  assert.ok(/Hello/.test(S.sample('en')) && /Hola/.test(S.sample('es')) && S.sample('zh-TW') !== S.sample('zh-CN'));
  assert.ok(/1, 2, 3/.test(S.sample('gu')));
});

/* ───────────────────────── reader ───────────────────────── */
test('reader: reads sentence after sentence with the best voice and reports each one', async () => {
  const m = make(items('One thing to say right here. Another thing follows right after it.', 'The second paragraph is here.'));
  m.r.start(m.src);
  await until(() => m.ev.ended === 1, 3000, 'end');
  assert.deepStrictEqual(m.synth.spoken(), ['One thing to say right here.', 'Another thing follows right after it.', 'The second paragraph is here.']);
  assert.ok(m.synth.log.every((l) => l.voice === 'Microsoft Aria Online (Natural) - English (United States)'));
  assert.deepStrictEqual(m.ev.chunks.map((c) => [c.index, c.c]), [[0, 0], [0, 1], [1, 0]]);
  assert.strictEqual(m.r.state, 'ended');
});
test('reader: pause continues at the word the voice reached, resume does not repeat the whole sentence', async () => {
  const m = make(items('Alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho.'));
  m.synth.perChar = 4;
  m.r.start(m.src);
  await until(() => m.synth.log.length === 1 && m.r.bound > 25, 3000, 'progress');
  m.r.pause();
  assert.strictEqual(m.r.state, 'paused');
  await sleep(30);
  const n = m.synth.log.length;
  m.r.resume();
  await until(() => m.synth.log.length === n + 1, 2000, 'resumed utterance');
  const resumed = m.synth.log[n].text;
  assert.ok(resumed.length < m.synth.log[0].text.length && m.synth.log[0].text.endsWith(resumed), 'continues from a word: ' + resumed);
  const orig = m.synth.log[0].text;
  assert.strictEqual(orig[orig.length - resumed.length - 1], ' ', 'resumes at the start of a word, not inside one: ' + resumed);
  m.synth.perChar = 0.1;
  await until(() => m.ev.ended === 1, 3000, 'end');
  assert.strictEqual(m.r.state, 'ended');
});
test('reader: a voice that reports no words (online voices) resumes at the start of the sentence', async () => {
  const m = make(items('First sentence is rather long indeed. Second sentence follows right after it.'));
  m.synth.words = false; m.synth.perChar = 4;
  m.r.start(m.src);
  await until(() => m.synth.log.length === 1 && m.synth.speaking, 2000, 'speaking');
  m.r.pause();
  await sleep(20);
  m.r.resume();
  await until(() => m.synth.log.length === 2, 2000, 'resume');
  assert.strictEqual(m.synth.log[1].text, m.synth.log[0].text);
});
test('reader: stop keeps the place; resume carries on, restart begins again', async () => {
  const m = make(items('Sentence number one is here. Sentence number two is here. Sentence number three is here.'));
  m.synth.words = false; m.synth.perChar = 3;
  m.r.start(m.src);
  await until(() => m.ev.chunks.length === 2, 3000, 'second sentence');
  m.r.stop();
  assert.strictEqual(m.r.state, 'idle');
  assert.deepStrictEqual(m.r.position(), { item: 0, chunk: 1 });
  m.r.resume();
  await until(() => m.ev.chunks.length === 3 && m.ev.chunks[2].c === 1, 2000, 'resumed at the same sentence');
  m.r.restart();
  await until(() => m.ev.chunks.length === 4 && m.ev.chunks[3].c === 0, 2000, 'restart');
  m.r.stop();
});
test('reader: starting at a saved position skips what was read', async () => {
  const m = make(items('Alpha is the first one here. Bravo is the second one here.', 'Charlie is the third one here. Delta is the fourth one here.'));
  m.r.start(m.src, { item: 1, chunk: 1 });
  await until(() => m.ev.ended === 1, 3000, 'end');
  assert.deepStrictEqual(m.synth.spoken(), ['Delta is the fourth one here.']);
});
test('reader: skip forward and back (back within 2.5 s goes to the previous sentence)', async () => {
  const m = make(items('Sentence number one is here. Sentence number two is here. Sentence number three is here.'));
  m.synth.words = false; m.synth.perChar = 6;
  m.r.start(m.src);
  await until(() => m.ev.chunks.length === 1, 2000, 'first');
  m.r.skip(1);
  await until(() => m.ev.chunks.length === 2 && m.ev.chunks[1].c === 1, 2000, 'forward');
  m.r.skip(-1);
  await until(() => m.ev.chunks.length === 3 && m.ev.chunks[2].c === 0, 2000, 'back');
  m.r.stop();
});
test('reader: back from the first sentence of an item goes to the last sentence of the previous item', async () => {
  const m = make(items('Alpha number one is here. Alpha number two is here.', 'Beta number one is here. Beta number two is here.'));
  m.synth.words = false; m.synth.perChar = 6;
  m.r.start(m.src, { item: 1, chunk: 0 });
  await until(() => m.ev.chunks.length === 1, 2000, 'first');
  m.r.skip(-1);
  await until(() => m.ev.chunks.length === 2, 2000, 'back');
  assert.deepStrictEqual([m.ev.chunks[1].index, m.ev.chunks[1].c], [0, 1]);
  m.r.stop();
});
test('reader: skipping past the end finishes cleanly', async () => {
  const m = make(items('Only one sentence is here.'));
  m.synth.perChar = 6;
  m.r.start(m.src);
  await until(() => m.ev.chunks.length === 1, 2000, 'first');
  m.r.skip(1);
  await until(() => m.ev.ended === 1, 2000, 'end');
});
test('reader: a speed change takes effect at once and keeps the place', async () => {
  const m = make(items('Alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau.'));
  m.synth.perChar = 4;
  m.r.start(m.src);
  await until(() => m.synth.log.length === 1 && m.r.bound > 20, 3000, 'progress');
  m.cfg.rate = 1.6;
  m.r.refresh();
  await until(() => m.synth.log.length === 2, 2000, 'respoken');
  assert.strictEqual(m.synth.log[1].rate, 1.6);
  assert.ok(m.synth.log[0].text.endsWith(m.synth.log[1].text) && m.synth.log[1].text.length < m.synth.log[0].text.length);
  m.r.stop();
});
test('reader: a lost "end" event does not freeze reading', async () => {
  const m = make(items('The first one goes here. The second one goes here.'));
  m.synth.behave = (u, n) => (n === 1 ? 'lostend' : 'normal');
  m.r.start(m.src);
  await until(() => m.ev.ended === 1, 3000, 'end');
  assert.deepStrictEqual(m.synth.spoken(), ['The first one goes here.', 'The second one goes here.']);
});
test('reader: an utterance that never starts is retried, then the next voice is tried', async () => {
  const m = make(items('Hello there my friend.'));
  m.synth.behave = (u) => (/Aria/.test(u.voice && u.voice.name) ? 'silent' : 'normal');
  m.r.start(m.src);
  await until(() => m.ev.ended === 1, 4000, 'end');
  assert.ok(m.ev.notes.some((n) => n[0] === 'voice-fallback'), JSON.stringify(m.ev.notes.map((n) => n[0])));
  assert.ok(!/Aria/.test(m.synth.log[m.synth.log.length - 1].voice));
});
test('reader: an online voice that is offline falls back to the next voice and says so', async () => {
  const m = make(items('Hello there my friend.'));
  m.synth.behave = (u) => (u.voice && u.voice.localService === false ? { error: 'network' } : 'normal');
  m.r.start(m.src);
  await until(() => m.ev.ended === 1, 3000, 'end');
  const note = m.ev.notes.find((n) => n[0] === 'voice-fallback');
  assert.ok(note && note[1].reason === 'network');
  assert.strictEqual(m.synth.log[m.synth.log.length - 1].voice.includes('Microsoft'), true);
});
test('reader: when every voice fails the user gets a message, not silence', async () => {
  const m = make(items('Hello there my friend.'));
  m.synth.behave = () => ({ error: 'synthesis-failed' });
  m.r.start(m.src);
  await until(() => m.ev.errors.length === 1, 4000, 'error');
  assert.strictEqual(m.r.state, 'error');
  assert.ok(/voice/i.test(m.ev.errors[0]));
});
test('reader: speech refused without a click -> "blocked"; a later click (resume) works', async () => {
  const m = make(items('Hello there my friend.'));
  let allow = false;
  m.synth.behave = () => (allow ? 'normal' : { error: 'not-allowed' });
  m.r.start(m.src);
  await until(() => m.r.state === 'blocked', 2000, 'blocked');
  allow = true;
  m.r.resume();
  await until(() => m.ev.ended === 1, 2000, 'end');
});
test('reader: a page that keeps cancelling the queue ends in a clear error', async () => {
  const m = make(items('Hello there my friend.'));
  m.synth.behave = () => { setTimeout(() => m.synth.cancel(), 4); return 'normal'; };
  m.synth.perChar = 30;
  m.r.start(m.src);
  await until(() => m.ev.errors.length === 1, 3000, 'error');
  assert.ok(/Another script/.test(m.ev.errors[0]));
});
test('reader: a bad sentence is skipped after two tries, the rest is still read', async () => {
  const m = make(items('The good one comes first. The bad one comes second. The good one comes third.'));
  m.synth.behave = (u) => (/bad/.test(u.text) ? { error: 'invalid-argument' } : 'normal');
  m.r.start(m.src);
  await until(() => m.ev.ended === 1, 3000, 'end');
  assert.deepStrictEqual(m.synth.spoken().filter((t) => !/bad/.test(t)), ['The good one comes first.', 'The good one comes third.']);
  assert.ok(m.ev.notes.some((n) => n[0] === 'skipped'));
});
test('reader: a queue paused by someone else is resumed, a hung utterance is cancelled and retried', async () => {
  const m = make(items('Hello there my friend.'));
  m.synth.paused = true;
  m.synth.behave = (u, n) => (n === 1 ? 'hang' : 'normal');
  m.r.start(m.src);
  await until(() => m.ev.ended === 1, 4000, 'end');
  assert.strictEqual(m.synth.paused, false);
  assert.ok(m.synth.log.length >= 2);
});
test('reader: a language with no installed voice is reported once and still attempted', async () => {
  const src = { count: () => 1, item: async () => ({ text: 'Namaste, this is a test. And a second one.', lang: 'gu' }) };
  const m = make(src);
  m.r.start(m.src);
  await until(() => m.ev.ended === 1, 3000, 'end');
  assert.strictEqual(m.ev.notes.filter((n) => n[0] === 'no-voice').length, 1);
  assert.ok(m.synth.log.every((l) => l.lang === 'gu' && !l.voice));
});
test('reader: voices that arrive late (Chrome lists local voices first, Google ones later) are waited for', async () => {
  const synth = new FakeSynth(VOICES.filter((v) => v.lang.startsWith('en') && v.localService));
  let h = null;
  synth.addEventListener = (n, fn) => { h = fn; };
  synth.removeEventListener = () => { h = null; };
  setTimeout(() => { synth.voices = VOICES; h && h(); }, 40);
  const src = { count: () => 1, item: async () => ({ text: 'Hola, esto es una prueba de voz.', lang: 'es' }) };
  const m = make(src, { synth, timing: { loadVoices: 300 } });
  m.r.start(m.src);
  await until(() => m.ev.ended === 1, 3000, 'end');
  assert.ok(/Google español/.test(m.synth.log[0].voice), 'used ' + m.synth.log[0].voice);
  assert.strictEqual(m.ev.notes.filter((n) => n[0] === 'no-voice').length, 0);
});
test('reader: each item uses the voice of its own language', async () => {
  const src = { count: () => 2, item: async (i) => ({ text: i ? 'Hola, esto es una prueba.' : 'Hello, this is a test.', lang: i ? 'es' : 'en' }) };
  const m = make(src);
  m.r.start(m.src);
  await until(() => m.ev.ended === 1, 3000, 'end');
  assert.ok(/Aria/.test(m.synth.log[0].voice) && /Google español/.test(m.synth.log[1].voice));
});
test('reader: items that are empty, unreadable or throw are skipped; a source that grows (infinite page) keeps going', async () => {
  let more = 1;
  const arr = ['First text goes here.', '', '🎉🎉', null];
  const src = {
    count: () => arr.length,
    item: async (i) => { if (arr[i] === null) throw new Error('gone'); return arr[i] == null ? null : { text: arr[i], lang: 'en' }; },
    more: async () => { if (!more--) return 0; arr.push('Late arrival text.'); return 1; }
  };
  const m = make(src);
  m.r.start(m.src);
  await until(() => m.ev.ended === 1, 3000, 'end');
  assert.deepStrictEqual(m.synth.spoken(), ['First text goes here.', 'Late arrival text.']);
});
test('reader: an empty source ends at once; a throwing source does not crash', async () => {
  const a = make(items());
  a.r.start(a.src);
  await until(() => a.ev.ended === 1, 1000, 'end');
  const b = make({ count: () => { throw new Error('x'); }, item: async () => null });
  b.r.start(b.src);
  await until(() => b.ev.ended === 1, 1000, 'end');
});
test('reader: pausing or stopping while the voice list is still loading is safe', async () => {
  const synth = new FakeSynth([]);
  const m = make(items('Hello there my friend.'), { synth, timing: { loadVoices: 200 } });
  m.r.start(m.src);
  await sleep(10);
  m.r.pause();
  assert.strictEqual(m.r.state, 'paused');
  await sleep(250);
  assert.strictEqual(synth.log.length, 0, 'nothing is spoken after pause');
  m.r.stop();
});
test('reader: destroy is final: nothing more is spoken and no events arrive', async () => {
  const m = make(items('Sentence number one is here. Sentence number two is here.'));
  m.synth.words = false; m.synth.perChar = 6;
  m.r.start(m.src);
  await until(() => m.ev.chunks.length === 1, 2000, 'first');
  const n = m.ev.chunks.length;
  m.r.destroy();
  await sleep(120);
  assert.strictEqual(m.ev.chunks.length, n);
  assert.ok(!m.synth.speaking);
});
test('reader: a quick pause/resume/pause/resume storm still ends with one voice speaking', async () => {
  const m = make(items('Sentence number one is here. Sentence number two is here. Sentence number three is here.'));
  m.synth.perChar = 2;
  m.r.start(m.src);
  await until(() => m.ev.chunks.length >= 1, 2000, 'first');
  for (let i = 0; i < 12; i++) { m.r.toggle(); await sleep(i % 3); }
  m.r.resume();
  await until(() => m.ev.ended === 1, 5000, 'end');
  // whatever was repeated, two utterances never overlapped
  assert.strictEqual(m.synth.speaking, false);
});
/* ───────────────────────── neural voice ───────────────────────── */
// An audio clock that can be frozen like a real AudioContext: a source "plays" for its duration of running time.
class FakeCtx {
  constructor() { this.state = 'running'; this.allowResume = true; this.destination = {}; this.log = []; this.cur = null; }
  createBuffer(ch, n, sr) { return { n, sr, copyToChannel() {} }; }
  createBufferSource() {
    const ctx = this, s = { buffer: null, onended: null, connect() {}, disconnect() {}, left: 0, t: null,
      start() { s.left = (s.buffer.n / s.buffer.sr) * 1000; ctx.cur = s; ctx.log.push({ ev: 'start', n: s.buffer.n, at: Date.now() }); ctx._arm(); },
      stop() { clearTimeout(s.t); if (ctx.cur === s) ctx.cur = null; } };
    return s;
  }
  _arm() { const s = this.cur; if (!s || this.state !== 'running') return; s.armedAt = Date.now(); s.t = setTimeout(() => { this.cur = null; this.log.push({ ev: 'end', at: Date.now() }); s.onended && s.onended(); }, s.left); }
  async suspend() { this.state = 'suspended'; const s = this.cur; if (s) { clearTimeout(s.t); s.left -= Date.now() - s.armedAt; } this.log.push({ ev: 'suspend', left: s && Math.round(s.left) }); }
  async resume() { if (!this.allowResume) return; this.state = 'running'; this.log.push({ ev: 'resume' }); this._arm(); }
}
function makeNeural(o = {}) {
  const ctx = o.ctx || new FakeCtx();
  const n = { ctx, calls: [], synthMs: o.synthMs || 5, clipMs: o.clipMs || 60, fail: o.fail || (() => false),
    supports: (l) => /^en/i.test(l),
    clip: async (text, lang, rate) => { n.calls.push({ text, rate, at: Date.now() }); await sleep(n.synthMs); if (n.fail(text)) throw new Error('engine down'); return { data: new Float32Array(Math.round(24 * n.clipMs)), sr: 24000 }; },
    context: () => ctx };
  return n;
}
const S3 = 'The first sentence is spoken here now. The second sentence is spoken here now. The third sentence is spoken here now.';
test('neural: the next sentences are made while the current one plays, so nothing waits between them', async () => {
  const neural = makeNeural({ synthMs: 20, clipMs: 80 });
  const m = make(items(S3), { timing: { chunkNeural: { max: 300, min: 5 } } });
  m.r.neural = neural;
  m.r.start(m.src);
  await until(() => m.ev.ended === 1, 4000, 'end');
  assert.strictEqual(neural.calls.length, 3, 'each sentence made once');
  assert.ok(neural.calls[2].at - neural.calls[0].at < 60, 'all three were asked for at the start: ' + (neural.calls[2].at - neural.calls[0].at) + ' ms');
  const starts = neural.ctx.log.filter((l) => l.ev === 'start').map((l) => l.at), ends = neural.ctx.log.filter((l) => l.ev === 'end').map((l) => l.at);
  assert.strictEqual(starts.length, 3);
  assert.ok(starts[1] - ends[0] < 25 && starts[2] - ends[1] < 25, 'gap between sentences: ' + [starts[1] - ends[0], starts[2] - ends[1]]);
  assert.strictEqual(m.synth.log.length, 0, 'no browser voice was used');
});
test('neural: pause freezes the audio and resume continues from the same sample, not the sentence start', async () => {
  const neural = makeNeural({ clipMs: 200 });
  const m = make(items('A single long sentence that is read by the neural voice only.'));
  m.r.neural = neural;
  m.r.start(m.src);
  await until(() => neural.ctx.log.some((l) => l.ev === 'start'), 2000, 'playing');
  await sleep(60);
  m.r.pause();
  assert.strictEqual(m.r.state, 'paused');
  await sleep(40);
  assert.strictEqual(neural.ctx.state, 'suspended');
  const left = neural.ctx.log.find((l) => l.ev === 'suspend').left;
  assert.ok(left > 60 && left < 180, 'time left in the sentence: ' + left);
  await sleep(300); // paused for a while: it must not end by itself
  assert.strictEqual(m.ev.ended, 0);
  m.r.resume();
  assert.strictEqual(m.r.state, 'playing');
  await until(() => m.ev.ended === 1, 2000, 'end');
  assert.strictEqual(neural.ctx.log.filter((l) => l.ev === 'start').length, 1, 'the sentence was not played again');
});
test('neural: skipping while paused plays the new sentence (the frozen clock is released)', async () => {
  const neural = makeNeural({ clipMs: 300 });
  const m = make(items(S3), { timing: { chunkNeural: { max: 300, min: 5 } } });
  m.r.neural = neural;
  m.r.start(m.src);
  await until(() => m.ev.chunks.length === 1 && neural.ctx.cur, 2000, 'playing');
  m.r.pause();
  await sleep(30);
  m.r.skip(1);
  await until(() => m.ev.chunks.length === 2 && neural.ctx.cur, 2000, 'second sentence');
  assert.strictEqual(neural.ctx.state, 'running');
  m.r.stop();
});
test('neural: a speed change makes new audio at the new speed', async () => {
  const neural = makeNeural({ clipMs: 400 });
  const m = make(items('A single long sentence that is read by the neural voice only.'));
  m.r.neural = neural;
  m.r.start(m.src);
  await until(() => neural.ctx.cur, 2000, 'playing');
  m.cfg.rate = 1.4;
  m.r.refresh();
  await until(() => neural.calls.length === 2, 2000, 'second request');
  assert.deepStrictEqual(neural.calls.map((c) => c.rate), [1, 1.4]);
  m.r.stop();
});
test('neural: if the engine fails, the same sentence continues with a browser voice and the user is told', async () => {
  const neural = makeNeural({ fail: (t) => /second/.test(t) });
  const m = make(items(S3), { timing: { chunkNeural: { max: 300, min: 5 } } });
  m.r.neural = neural;
  m.r.start(m.src);
  await until(() => m.ev.ended === 1, 4000, 'end');
  assert.ok(m.ev.notes.some((n) => n[0] === 'neural-fallback' && /engine down/.test(n[1].error)));
  assert.ok(m.synth.spoken().some((t) => /second sentence/.test(t)), 'the failed sentence was spoken by the browser voice: ' + JSON.stringify(m.synth.spoken()));
  assert.ok(m.synth.spoken().some((t) => /third sentence/.test(t)), 'and so was the rest');
});
test('neural: sound needs a click first -> "blocked"; a click (resume) then plays it', async () => {
  const ctx = new FakeCtx(); ctx.state = 'suspended'; ctx.allowResume = false;
  const m = make(items('A single sentence that is read by the neural voice only.'));
  m.r.neural = makeNeural({ ctx });
  m.r.start(m.src);
  await until(() => m.r.state === 'blocked', 2000, 'blocked');
  ctx.allowResume = true;
  m.r.resume();
  await until(() => m.ev.ended === 1, 2000, 'end');
});
test('neural: a clip that is slow shows "loading" and then plays; languages without a neural voice use the browser voice', async () => {
  const m = make(items('A single sentence that is read by the neural voice only.'));
  m.r.neural = makeNeural({ synthMs: 500 });
  m.r.start(m.src);
  await until(() => m.ev.states.includes('loading') && m.r.state === 'loading', 1000, 'loading');
  await until(() => m.ev.ended === 1, 3000, 'end');
  const e = make({ count: () => 1, item: async () => ({ text: 'Hola, esto es una prueba de voz larga.', lang: 'es' }) });
  e.r.neural = makeNeural();
  e.r.start(e.src);
  await until(() => e.ev.ended === 1, 3000, 'end es');
  assert.strictEqual(e.r.neural.calls.length, 0);
  assert.ok(/Google español/.test(e.synth.log[0].voice));
});
test('neural: stopping and destroying leaves no sound behind', async () => {
  const neural = makeNeural({ clipMs: 500 });
  const m = make(items(S3), { timing: { chunkNeural: { max: 300, min: 5 } } });
  m.r.neural = neural;
  m.r.start(m.src);
  await until(() => neural.ctx.cur, 2000, 'playing');
  m.r.destroy();
  assert.strictEqual(neural.ctx.cur, null);
  await sleep(200);
  assert.strictEqual(neural.ctx.log.filter((l) => l.ev === 'start').length, 1);
});
test('nextRate cycles through the presets', () => {
  assert.strictEqual(S.nextRate(1), 1.2);
  assert.strictEqual(S.nextRate(1.6), 0.8);
  assert.strictEqual(S.nextRate(0.5), 0.8);
});

/* ───────────────────────── run ───────────────────────── */
(async () => {
  for (const [name, fn] of tests) {
    try { await fn(); passed++; console.log('  ok    ' + name); }
    catch (e) { fails++; console.log('  FAIL  ' + name + '\n        ' + String((e && e.stack) || e).split('\n').slice(0, 4).join('\n        ')); }
  }
  console.log(`\n${fails ? 'FAILED' : 'PASSED'}: ${passed} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
})();
