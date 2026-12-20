/* ScreenText Translate: read-aloud engine.
   Loaded as a content script (card + page reading) and by the popup (voice list + preview). It has no DOM of its own.

   What makes it sound natural, using only the voices the browser already has (nothing is downloaded or sent by us):
   1. It picks the best voice installed for the language: "Natural"/"Neural" voices first (Edge), then Google, Premium/Enhanced
      (macOS), then plain system voices; novelty and robotic voices last.
   2. Text is cleaned before it is spoken (links, emoji, markdown, bullets, stray symbols, SHOUTING headings) and cut into
      sentences, so every utterance has proper sentence intonation and a real pause after it. Very short sentences are merged
      with their neighbour ("Mr." + "Smith went home.") and long ones are cut at a comma, never mid-phrase.
   3. Pause and resume really continue where the voice stopped (the word, when the voice reports it, else the sentence).
   4. Chrome's known speech bugs are handled: voices that load late, an utterance dropped right after cancel(), long utterances
      that die after ~15 s, a lost "end" event, a stuck queue, and speak() being refused without a click. */
(function (g) {
  'use strict';
  const STT = (g.STT = g.STT || {});

  const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;

  /* ───────────────────────────── text → speakable text ───────────────────────────── */

  const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"'”’)\]]*[^\s<>"'”’)\].,;:!?]/gi; // a full stop right after a link is not part of it
  const EMOJI_RE = /(?:\p{Regional_Indicator}{2}|\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?)*)/gu;
  // control characters, soft hyphen, zero-width space, direction marks, word joiner, BOM, variation selector, keycap (ZWJ/ZWNJ stay: Indic and Persian scripts use them)
  const INVISIBLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\ufe0f\u20e3]/g;
  const SPACES = /[\u00a0\u2007\u202f]/g;
  const BULLETS = /[\u2022\u2023\u25cf\u25cb\u25a0\u25a1\u25aa\u25ab\u25b6\u25ba\u25c6\u25c7\u2605\u2606\u25e6\u2043\u2219\u00b7]/g;
  const ARROWS = /[\u2190-\u2193\u21d0-\u21d4\u2794\u279c\u27a1\u2b05-\u2b07]/g;
  const TERMINAL = /[.!?…。！？؟।॥:;]["'”’»)\]]*$/u;

  // Text -> what the voice should say. Never changes the meaning, only removes what a voice would stumble over.
  function clean(text, lang) {
    let s = String(text == null ? '' : text);
    s = s.replace(/-[ \t]*\r?\n[ \t]*(?=\p{Ll})/gu, '');        // "exam-\nple" -> "example"
    s = s.replace(INVISIBLE, '').replace(SPACES, ' ');
    s = s.replace(EMOJI_RE, ' ');
    s = s.replace(URL_RE, ' ');
    s = s.replace(/\[\d{1,3}\]/g, ' ');                          // citation marks [12]
    s = s.replace(/[-=_*~]{3,}|[·•]{3,}|\.{5,}/g, ' . '); // a rule or a dot leader is a pause
    s = s.replace(BULLETS, ', ').replace(ARROWS, ', ').replace(/[|¦]/g, ', ');
    s = s.replace(/[*_~`^\\{}<>]/g, ' ');
    s = s.replace(/#(?!\d)/g, '');                               // #hashtag -> hashtag; "#1" stays
    s = s.replace(/([!?])\1+/g, '$1').replace(/\.{4}/g, '…').replace(/([,;:])\1+/g, '$1');
    s = s.replace(/\s*\n\s*/g, ' ').replace(/[ \t]{2,}/g, ' ');
    s = s.replace(/\s+([.,;:!?…。！？])/gu, '$1').replace(/,\s*([.!?…])/g, '$1').replace(/(^|\s),\s*/g, '$1').replace(/^[\s,.;:]+/, '');
    s = s.replace(/\s{2,}/g, ' ').trim();
    // a headline in capitals is spelled out by some voices: say it like a sentence
    const letters = s.match(/\p{L}/gu) || [];
    if (letters.length >= 8) {
      const cased = letters.filter((c) => c.toLowerCase() !== c.toUpperCase());
      if (cased.length >= 8 && !cased.some((c) => c !== c.toUpperCase())) {
        try { s = s.toLocaleLowerCase(lang || undefined); } catch (e) { s = s.toLowerCase(); }
      }
    }
    return s;
  }

  const speakable = (s) => /[\p{L}\p{N}]/u.test(s);

  // A soft line break in the middle of a sentence ("...walked to the\nmarket") becomes a space. Same length, so offsets stay valid.
  function unwrap(t) {
    let out = '', last = 0;
    for (let i = t.indexOf('\n'); i >= 0; i = t.indexOf('\n', i + 1)) {
      const ps = t.lastIndexOf('\n', i - 1) + 1;
      const prev = t.slice(ps, i).trimEnd();
      const nx = t.slice(i + 1).match(/^[ \t]*(\S)/);
      if (prev.length >= 40 && !TERMINAL.test(prev) && nx && /\p{Ll}/u.test(nx[1]) && t[i - 1] !== '\n' && t[i + 1] !== '\n') {
        out += t.slice(last, i) + ' ';
        last = i + 1;
      }
    }
    return out + t.slice(last);
  }

  function sentenceRanges(text, lang) {
    const out = [];
    let seg = null;
    try { seg = new Intl.Segmenter(lang || undefined, { granularity: 'sentence' }); } catch (e) {
      try { seg = new Intl.Segmenter(undefined, { granularity: 'sentence' }); } catch (e2) { seg = null; }
    }
    if (seg) {
      for (const s of seg.segment(text)) out.push([s.index, s.index + s.segment.length]);
    } else {
      const re = /[^.!?…。！？؟।\n]+(?:[.!?…。！？؟।]+["'”’)»\]]*|\n|$)\s*/gu;
      let m;
      while ((m = re.exec(text))) out.push([m.index, m.index + m[0].length]);
    }
    return out.map(([a, b]) => {
      while (a < b && /\s/.test(text[a])) a++;
      while (b > a && /\s/.test(text[b - 1])) b--;
      return [a, b];
    }).filter(([a, b]) => b > a);
  }

  // Cuts [a,b) into pieces of at most `max` characters: at a comma/dash if one is near, else at a space, else (CJK) anywhere.
  function splitLong(text, a, b, max) {
    const out = [];
    const lo = Math.floor(max * 0.4);
    const clause = (i) => { // may the text be cut right after text[i]?
      const c = text[i];
      if (/[，、；：—–]/.test(c)) return true;
      return /[,;:]/.test(c) && (i + 1 >= text.length || /\s/.test(text[i + 1]));
    };
    while (b - a > max) {
      let cut = -1;
      for (let k = max - 1; k >= lo; k--) if (clause(a + k)) { cut = k + 1; break; }
      if (cut < 0) for (let k = max - 1; k >= lo; k--) if (/\s/.test(text[a + k])) { cut = k + 1; break; }
      if (cut < 0) {
        cut = max;
        if (/[\ud800-\udbff]/.test(text[a + cut - 1])) cut--; // never cut a surrogate pair in two
      }
      let e = a + cut;
      while (e > a && /\s/.test(text[e - 1])) e--;
      if (e > a) out.push([a, e]);
      a += cut;
      while (a < b && /\s/.test(text[a])) a++;
    }
    if (b > a) out.push([a, b]);
    return out;
  }

  // text -> [{ s, e, text, brk }]: s..e is the range in the ORIGINAL text (for highlighting), text is what the voice says,
  // brk is the pause (ms) to leave afterwards.
  function chunkText(raw, lang, o) {
    o = o || {};
    const text = unwrap(String(raw == null ? '' : raw));
    // Chinese/Japanese/Korean carry far more in a character and are spoken slower per character: shorter pieces, and no space between them
    const letters = text.match(/\p{L}/gu) || [];
    const cjk = letters.length > 0 && letters.filter((c) => CJK.test(c)).length / letters.length > 0.3;
    const max = o.max || (cjk ? 70 : 200), min = o.min || (cjk ? 8 : 24);
    const out = [];
    // a "?" or "." inside a link must not end a sentence: the splitter sees the links as plain letters (same length, so offsets hold)
    const flat = text.replace(URL_RE, (m) => 'x'.repeat(m.length));
    for (const [a, b] of sentenceRanges(flat, lang)) {
      for (const [s, e] of splitLong(text, a, b, max)) {
        const c = clean(text.slice(s, e), lang);
        if (!speakable(c)) continue;
        const prev = out[out.length - 1];
        const hard = prev && /\n/.test(text.slice(prev.e, s));
        if (prev && !hard && prev.text.length < min && prev.text.length + 1 + c.length <= max) {
          prev.text += (cjk ? '' : ' ') + c; prev.e = e; // a very short sentence joins the next one
          continue;
        }
        out.push({ s, e, text: c, brk: 0 });
      }
    }
    // the end of a line or of the text without punctuation (a heading, a list item): a full stop gives the voice its falling tone and a pause
    out.forEach((ch, i) => {
      const next = out[i + 1];
      const lineEnd = !next || /\n/.test(text.slice(ch.e, next.s));
      if (lineEnd && !TERMINAL.test(ch.text) && /[\p{L}\p{N}]["'”’»)\]]*$/u.test(ch.text)) ch.text += CJK.test(ch.text.slice(-1)) ? '。' : '.';
      ch.brk = next && lineEnd ? 140 : 0;
    });
    return out;
  }

  /* ───────────────────────────── voices ───────────────────────────── */

  // Our language codes -> the codes voices use
  const VOICE_LANG = { tl: ['fil', 'tl'], he: ['he', 'iw'], no: ['nb', 'no', 'nn'], 'zh-CN': ['zh-CN', 'cmn-CN', 'zh'], 'zh-TW': ['zh-TW', 'cmn-TW', 'zh-HK', 'yue-HK'], id: ['id', 'in'] };
  const voiceLangs = (code) => {
    const c = String(code || 'en').replace('_', '-');
    return VOICE_LANG[c] || [c];
  };
  // 2 = same language and region, 1 = same language, 0 = other
  function langMatch(vlang, wants) {
    const v = String(vlang || '').replace('_', '-').toLowerCase();
    const vb = v.split('-')[0];
    let best = 0;
    for (const w of wants) {
      const c = String(w).toLowerCase();
      if (v === c) return 2;
      if (c.split('-')[0] === vb) best = 1;
    }
    return best;
  }

  const NOVELTY = /\b(albert|bad news|bahh|bells|boing|bubbles|cellos|deranged|good news|hysterical|jester|pipe organ|organ|superstar|trinoids|whisper|wobble|zarvox)\b/i;
  const ROBOTIC = /\b(espeak|compact|fred|junior|ralph|kathy|agnes|bruce|vicki|victoria|princess)\b/i;

  function scoreVoice(v, wants, ui) {
    const m = langMatch(v.lang, wants);
    if (!m) return -Infinity;
    const n = String(v.name || '');
    let sc = m === 2 ? 100 : 60;
    if (/natural/i.test(n)) sc += 55;
    else if (/neural|wavenet|studio|journey|polyglot|multilingual/i.test(n)) sc += 45;
    else if (/premium|enhanced|siri/i.test(n)) sc += 38;
    if (/^google\b/i.test(n)) sc += 32;
    if (/online/i.test(n)) sc += 10;
    if (v.localService === false) sc += 6;             // voices streamed from a service are usually the more natural ones
    if (NOVELTY.test(n)) sc -= 80; else if (ROBOTIC.test(n)) sc -= 40;
    const region = String(v.lang || '').replace('_', '-').split('-')[1];
    if (region && ui && ui.region && region.toUpperCase() === ui.region) sc += 12; // en-CA for a browser that is set to en-CA
    else if (region && /^US$/i.test(region)) sc += 4;
    if (v.default) sc += 3;
    return sc;
  }

  function uiRegion() {
    try { const r = String((g.navigator && g.navigator.language) || '').split('-')[1]; return r ? { region: r.toUpperCase() } : null; } catch (e) { return null; }
  }

  // Voices that can speak `code`, best first. opts.offlineOnly drops voices that stream from an online service.
  function rankVoices(voices, code, opts) {
    opts = opts || {};
    const wants = voiceLangs(code);
    const ui = opts.ui === undefined ? uiRegion() : opts.ui;
    return (voices || [])
      .filter((v) => v && !(opts.offlineOnly && v.localService === false))
      .map((v) => ({ voice: v, score: scoreVoice(v, wants, ui) }))
      .filter((x) => x.score > -Infinity)
      .sort((a, b) => b.score - a.score || String(a.voice.name).localeCompare(String(b.voice.name)))
      .map((x) => x.voice);
  }

  const baseOf = (c) => String(c || '').replace('_', '-').split('-')[0].toLowerCase();
  // The user's pick for this language (settings.voices is keyed by language code), if that voice still exists and speaks it.
  function savedVoice(voices, code, saved) {
    if (!saved) return null;
    const uri = saved[code] || saved[baseOf(code)];
    if (!uri) return null;
    const v = (voices || []).find((x) => x.voiceURI === uri || x.name === uri);
    return v && langMatch(v.lang, voiceLangs(code)) ? v : null;
  }
  // Candidates in the order to try them: the user's choice, then the ranked list.
  function voiceCandidates(voices, code, cfg) {
    cfg = cfg || {};
    const ranked = rankVoices(voices, code, { offlineOnly: cfg.offlineOnly, ui: cfg.ui });
    const mine = savedVoice(voices, code, cfg.voices);
    if (mine && !(cfg.offlineOnly && mine.localService === false)) return [mine, ...ranked.filter((v) => v !== mine)];
    return ranked;
  }

  // "Microsoft Aria Online (Natural) - English (United States)" -> "Aria Online (Natural) · online"
  function voiceLabel(v) {
    const n = String(v.name || v.voiceURI || '').replace(/\s+-\s+.*$/, '').replace(/^Microsoft\s+/i, '');
    const how = v.localService === false || /online/i.test(v.name || '') ? 'online' : 'on this device';
    return n + ' · ' + how;
  }

  const safeVoices = (synth) => { try { return Array.from(synth.getVoices() || []); } catch (e) { return []; } };
  // Chrome fills the voice list late: wait for "voiceschanged" (but never forever: some systems have no voices at all).
  function loadVoices(synth, ms) {
    return new Promise((res) => {
      const have = safeVoices(synth);
      if (have.length) return res(have);
      let done = false, t = null;
      const h = () => { if (safeVoices(synth).length) fin(); };
      const fin = () => {
        if (done) return;
        done = true; clearTimeout(t);
        try { synth.removeEventListener('voiceschanged', h); } catch (e) { /* none */ }
        res(safeVoices(synth));
      };
      try { synth.addEventListener('voiceschanged', h); } catch (e) { /* none */ }
      t = setTimeout(fin, ms || 2500);
    });
  }

  // The list can be partial at first (local voices now, Google's online ones a moment later): wait until it grows beyond `count`.
  function moreVoices(synth, count, ms) {
    return new Promise((res) => {
      let done = false, t = null;
      const h = () => { if (safeVoices(synth).length > count) fin(); };
      const fin = () => {
        if (done) return;
        done = true; clearTimeout(t);
        try { synth.removeEventListener('voiceschanged', h); } catch (e) { /* none */ }
        res(safeVoices(synth));
      };
      try { synth.addEventListener('voiceschanged', h); } catch (e) { /* none */ }
      t = setTimeout(fin, ms || 1500);
    });
  }

  const SAMPLES = {
    en: 'Hello! This is how I will read the text on your screen.',
    es: '¡Hola! Así es como leeré en voz alta el texto de tu pantalla.',
    fr: 'Bonjour ! Voici comment je lirai à voix haute le texte de votre écran.',
    de: 'Hallo! So lese ich dir den Text auf deinem Bildschirm vor.',
    it: 'Ciao! Ecco come leggerò ad alta voce il testo sul tuo schermo.',
    pt: 'Olá! É assim que vou ler em voz alta o texto da sua tela.',
    nl: 'Hallo! Zo lees ik de tekst op je scherm voor.',
    ru: 'Здравствуйте! Вот так я буду читать вслух текст на вашем экране.',
    uk: 'Вітаю! Ось так я читатиму вголос текст на вашому екрані.',
    pl: 'Cześć! Tak będę czytać na głos tekst z Twojego ekranu.',
    tr: 'Merhaba! Ekranındaki metni sana böyle sesli okuyacağım.',
    ar: 'مرحبًا! هكذا سأقرأ لك النص الموجود على شاشتك بصوت عالٍ.',
    hi: 'नमस्ते! मैं आपकी स्क्रीन पर लिखा पाठ इस तरह पढ़कर सुनाऊँगा।',
    ja: 'こんにちは。画面のテキストを、このように読み上げます。',
    ko: '안녕하세요! 화면에 있는 글을 이렇게 읽어 드릴게요.',
    'zh-CN': '你好！我会像这样为你朗读屏幕上的文字。',
    'zh-TW': '你好！我會像這樣為你朗讀螢幕上的文字。',
    vi: 'Xin chào! Đây là cách tôi đọc to văn bản trên màn hình của bạn.',
    id: 'Halo! Beginilah cara saya membacakan teks di layar Anda.',
    sv: 'Hej! Så här kommer jag att läsa upp texten på din skärm.',
    el: 'Γεια σας! Έτσι θα διαβάζω δυνατά το κείμενο στην οθόνη σας.',
    he: 'שלום! כך אקריא לך את הטקסט שעל המסך.'
  };
  // A language without a written sample counts aloud: any voice can do that, in its own language.
  const sample = (code) => SAMPLES[code] || SAMPLES[baseOf(code)] || '1, 2, 3, 4, 5, 6, 7, 8, 9, 10.';

  /* ───────────────────────────── the reader ───────────────────────────── */
  /* A source is { count(): number|Promise, item(i): Promise<{ text, lang, ... } | null>, more?(): Promise<number> }.
     The reader speaks item after item, sentence after sentence, and tells its owner where it is:
       state(s)   idle | loading | playing | paused | blocked | ended | error
       item(it, i, resumed)   an item's text was loaded (scroll to it, draw the frame...)
       chunk(info)   { item, index, c, s, e, text, lang, voice, total, resumed }  a sentence is about to be spoken
       end()      the last item has been read
       error(msg) something the user should know (state is 'error' afterwards)
       note(kind, info)   no-voice | voice-fallback | skipped | neural-fallback                                                              */
  class Reader {
    constructor(o) {
      this.synth = o.synth;
      this.U = o.Utterance;
      this.cfg = o.config || (() => ({}));
      this.t = Object.assign({ start: 6500, gapItem: 160, afterCancel: 70, stuckBase: 5000, loadVoices: 2500, pauseScale: 1, chunk: null, chunkNeural: { max: 300, min: 50 } }, o.timing || {});
      this.neural = o.neural || null;          // optional neural engine: { supports(lang), clip(text, lang, rate) -> Promise<{ data: Float32Array, sr }>, context() -> AudioContext }
      this._neuralOff = false; this._clips = new Map(); this._np = null;
      this.h = {};
      this.state = 'idle';
      this.gen = 0;
      this.src = null; this.ii = 0; this.ci = 0;
      this.chunks = null; this.itemObj = null;
      this.resumeAt = 0; this.bound = 0;
      this._u = null; this._abort = null; this._lastCancel = 0; this._startedAt = 0;
      this._pre = null; this._voiceMemo = new Map(); this._noted = new Set();
    }

    on(name, fn) { this.h[name] = fn; return this; }
    _emit(name, a, b, c) { try { if (this.h[name]) this.h[name](a, b, c); } catch (e) { /* a faulty listener must not stop the voice */ } }
    _set(s) { if (this.state !== s) { this.state = s; this._emit('state', s); } }
    get busy() { return this.state === 'playing' || this.state === 'loading'; }

    // where we are: { item, chunk }
    position() { return { item: this.ii, chunk: this.chunks ? Math.min(this.ci, Math.max(0, this.chunks.length - 1)) : (Number.isFinite(this.ci) ? this.ci : 0) }; }
    current() { return this.itemObj && this.chunks && this.chunks[this.ci] ? { item: this.itemObj, index: this.ii, chunk: this.chunks[this.ci], c: this.ci } : null; }

    start(src, pos) {
      this._halt();
      this.src = src;
      this.ii = Math.max(0, (pos && pos.item) || 0);
      this.ci = Math.max(0, (pos && pos.chunk) || 0);
      this.chunks = null; this.itemObj = null; this.resumeAt = 0;
      this._voiceMemo.clear(); this._noted.clear();
      this._run();
    }
    pause() {
      if (this._np && this.state === 'playing') { // neural voice: freeze the audio clock, so resume continues at the exact sample
        this._np.paused = true;
        try { this._np.ctx.suspend(); } catch (e) { /* ignore */ }
        this._set('paused');
        return;
      }
      if (!this.busy) return;
      this._halt();
      this.resumeAt = this._wordStart();
      const ch = this.chunks && this.chunks[this.ci];
      if (ch && this.resumeAt < 0) { this.ci++; this.resumeAt = 0; } // it was on the last word
      this._set('paused');
    }
    // Where, inside the sentence being spoken, should speech continue? Voices that report words tell us; others restart the sentence.
    // -1: nothing worth repeating is left in the sentence.
    _wordStart() {
      const ch = this.chunks && this.chunks[this.ci];
      if (!ch || !(this.bound > 0)) return 0;
      let k = Math.min(this.bound, ch.text.length);
      while (k > 0 && !/\s/.test(ch.text[k - 1])) k--;
      return ch.text.slice(k).trim().length < 3 ? -1 : k;
    }
    resume() {
      if (this._np && this._np.paused && this.state === 'paused') {
        this._np.paused = false;
        try { this._np.ctx.resume(); } catch (e) { /* ignore */ }
        this._set('playing');
        return;
      }
      if (this.src && this.state !== 'playing' && this.state !== 'loading') this._run();
    }
    toggle() { if (this.busy) this.pause(); else this.resume(); }
    stop() { // the position is kept: resume() carries on from here, restart() begins again
      this._halt();
      const k = this.state === 'playing' || this.state === 'loading' ? this._wordStart() : this.resumeAt;
      if (k < 0) { this.ci++; this.resumeAt = 0; } else this.resumeAt = k;
      if (this.state !== 'ended') this._set('idle');
    }
    restart() { if (!this.src) return; this._halt(); this.ii = 0; this.ci = 0; this.chunks = null; this.itemObj = null; this.resumeAt = 0; this._run(); }
    // dir +1: next sentence; -1: back (to the start of this sentence if it has been playing a while, else the one before)
    skip(dir) {
      if (!this.src) return;
      const playedFor = this._startedAt ? Date.now() - this._startedAt : 0;
      const wasPlaying = this.state === 'playing';
      this._halt();
      this.resumeAt = 0;
      if (dir > 0) this.ci++;
      else if (!(wasPlaying && playedFor > 2500)) {
        if (this.ci > 0) this.ci--;
        else if (this.ii > 0) { this.ii--; this.chunks = null; this.itemObj = null; this.ci = Infinity; }
      }
      this._run();
    }
    // speed or voice changed while speaking: carry on from the word we are at, with the new setting
    refresh() {
      if (this.state !== 'playing') return;
      this._halt();
      const k = this._wordStart();
      if (k < 0) { this.ci++; this.resumeAt = 0; } else this.resumeAt = k;
      this._voiceMemo.clear();
      this._run();
    }
    // switch the neural voice on or off (or to another voice) while reading; the next sentence uses it
    setNeural(n) { this.neural = n || null; this._neuralOff = false; this._clips.clear(); }
    destroy() { this._halt(); this.src = null; this.h = {}; this.state = 'idle'; }

    /* ── internals ── */
    _cancel() {
      if (this._np && this._np.paused) { this._np.paused = false; try { this._np.ctx.resume(); } catch (e) { /* ignore */ } } // a frozen clock would block the next sentence
      if (this._abort) { const a = this._abort; this._abort = null; a('canceled'); }
      try { this.synth.cancel(); } catch (e) { /* no speech */ }
      this._lastCancel = Date.now();
      this._u = null;
    }
    _halt() { this.gen++; this._cancel(); this._startedAt = 0; this._pre = null; }

    async _count() { try { return Number(await this.src.count()) || 0; } catch (e) { return 0; } }
    _item(i) {
      if (this._pre && this._pre.i === i) return this._pre.p;
      const p = Promise.resolve().then(() => this.src.item(i)).catch(() => null);
      this._pre = { i, p };
      return p;
    }

    async _wait(gen, ms) {
      if (ms > 0) await sleep(ms);
      return gen === this.gen;
    }

    async _voicesFor(lang) {
      const key = String(lang || '');
      let m = this._voiceMemo.get(key);
      if (!m) {
        let all = await loadVoices(this.synth, this.t.loadVoices);
        const cfg = this.cfg() || {};
        let list = voiceCandidates(all, key, { offlineOnly: cfg.offlineOnly, voices: cfg.voices });
        if (!list.length) { // maybe the voices for this language are still on their way
          all = await moreVoices(this.synth, all.length, this.t.loadVoices);
          list = voiceCandidates(all, key, { offlineOnly: cfg.offlineOnly, voices: cfg.voices });
        }
        m = { list, i: 0 };
        this._voiceMemo.set(key, m);
      }
      return m;
    }

    async _run() {
      const gen = ++this.gen;
      const alive = () => gen === this.gen;
      this.bound = this.resumeAt;
      this._set('loading');
      let fails = 0, external = 0, skipped = 0;
      try {
        for (;;) {
          if (!alive()) return;
          if (!this.chunks) {
            const n = await this._count();
            if (!alive()) return;
            if (this.ii >= n) {
              const more = this.src.more ? await this.src.more().catch(() => 0) : 0;
              if (!alive()) return;
              if (!more) { this.ii = 0; this.ci = 0; this._set('ended'); this._emit('end'); return; }
            }
            const it = await this._item(this.ii);
            if (!alive()) return;
            const chunks = it && it.text ? chunkText(it.text, it.lang, this._neuralOn(it.lang) ? this.t.chunkNeural : this.t.chunk) : [];
            if (!chunks.length) { this.ii++; this.ci = 0; this.resumeAt = 0; continue; }
            this.itemObj = it; this.chunks = chunks;
            if (this.ci === Infinity) this.ci = chunks.length - 1;
            this._emit('item', it, this.ii, this.ci > 0 || this.resumeAt > 0);
          }
          const ch = this.chunks[this.ci];
          if (!ch) {
            this.ii++; this.ci = 0; this.chunks = null; this.itemObj = null; this.resumeAt = 0; this.bound = 0;
            const rate = clamp((this.cfg() || {}).rate || 1, 0.5, 2);
            if (!(await this._wait(gen, this.t.gapItem / rate))) return;
            continue;
          }
          if (this.ci === this.chunks.length - 1) this._item(this.ii + 1); // the next item is read in while the last sentence of this one plays
          if (this._neuralOn(this.itemObj.lang)) { // the neural voice: sentences are made ahead of time, so nothing waits between them
            const lang = this.itemObj.lang;
            this._emit('chunk', { item: this.itemObj, index: this.ii, c: this.ci, s: ch.s, e: ch.e, text: ch.text, lang, voice: null, engine: 'neural', total: this.chunks.length, resumed: false });
            this._prefetch();
            const nr = await this._speakNeural(gen, ch, lang);
            if (!alive()) return;
            if (nr === 'end') {
              fails = 0; external = 0;
              this.ci++; this.resumeAt = 0; this.bound = 0;
              if (ch.brk && !(await this._wait(gen, ch.brk * this.t.pauseScale))) return;
            } else if (nr === 'blocked') { this._set('blocked'); return; }
            else if (nr === 'canceled') { if (++external >= 3) { this._fail('The audio keeps being interrupted.'); return; } }
            else { // the neural voice failed: carry on with a browser voice from this very sentence
              this._neuralOff = true; this._clips.clear();
              this._emit('note', 'neural-fallback', { error: String(nr).replace(/^fail:/, '') });
              this.chunks = chunkText(this.itemObj.text, lang, this.t.chunk);
              this.ci = Math.max(0, this.chunks.findIndex((c) => c.e > ch.s));
            }
            continue;
          }
          const vs = await this._voicesFor(this.itemObj.lang);
          if (!alive()) return;
          const voice = vs.list[vs.i] || null;
          if (!voice && !vs.list.length && !this._noted.has(this.itemObj.lang)) { this._noted.add(this.itemObj.lang); this._emit('note', 'no-voice', { lang: this.itemObj.lang }); }
          this._set('playing');
          this._emit('chunk', { item: this.itemObj, index: this.ii, c: this.ci, s: ch.s, e: ch.e, text: ch.text, lang: this.itemObj.lang, voice, total: this.chunks.length, resumed: this.resumeAt > 0 });
          const r = await this._speak(gen, ch, this.itemObj.lang, voice);
          if (!alive()) return;
          if (r === 'end') {
            fails = 0; external = 0;
            this.ci++; this.resumeAt = 0; this.bound = 0;
            if (ch.brk && !(await this._wait(gen, ch.brk * this.t.pauseScale))) return;
          } else if (r === 'blocked') {
            this._set('blocked');
            return;
          } else if (r === 'canceled') { // somebody else (the page) cancelled the queue: try again, then give up
            if (++external >= 3) { this._fail('Another script on this page keeps stopping the voice.'); return; }
          } else { // 'stuck' | 'error:<code>'
            const code = r === 'stuck' ? 'stuck' : r.slice(6);
            const voiceFault = /^(synthesis-unavailable|synthesis-failed|voice-unavailable|language-unavailable|network|audio-busy|audio-hardware)$/.test(code) || (code === 'stuck' && fails >= 1);
            if (voiceFault && vs.i + 1 < vs.list.length) {
              this._emit('note', 'voice-fallback', { from: voice, to: vs.list[vs.i + 1], reason: code });
              vs.i++; fails = 0;
            } else if (++fails >= 2) {
              if (voiceFault || ++skipped > 3) { this._fail(failText(code)); return; }
              this._emit('note', 'skipped', { text: ch.text });
              this.ci++; this.resumeAt = 0; this.bound = 0; fails = 0;
            }
          }
        }
      } catch (e) {
        if (alive()) this._fail('The voice stopped unexpectedly (' + ((e && e.message) || e) + ').');
      }
    }

    _neuralOn(lang) { return !!(this.neural && !this._neuralOff && this.neural.supports(lang)); }

    // one sentence of audio, made once however often it is asked for (the next ones are asked for while the current one plays)
    _clip(text, lang) {
      const rate = clamp(Number((this.cfg() || {}).rate) || 1, 0.5, 2);
      const key = rate + '|' + lang + '|' + text;
      let p = this._clips.get(key);
      if (!p) {
        p = Promise.resolve().then(() => this.neural.clip(text, lang, rate));
        p.catch(() => this._clips.delete(key));
        this._clips.set(key, p);
        if (this._clips.size > 12) this._clips.delete(this._clips.keys().next().value);
      }
      return p;
    }
    _prefetch() {
      const lang = this.itemObj.lang;
      for (let k = 1; k <= 2; k++) { const c = this.chunks[this.ci + k]; if (c) this._clip(c.text, lang).catch(() => {}); }
      if (this.ci >= this.chunks.length - 2) { // the sentence after this item's last one belongs to the next item
        this._item(this.ii + 1).then((it) => {
          if (!it || !it.text || !this._neuralOn(it.lang)) return;
          const first = chunkText(it.text, it.lang, this.t.chunkNeural)[0];
          if (first) this._clip(first.text, it.lang).catch(() => {});
        }).catch(() => {});
      }
    }

    // Plays one sentence of neural audio. Resolves 'end' | 'canceled' | 'blocked' | 'fail:<why>'.
    async _speakNeural(gen, ch, lang) {
      const pr = this._clip(ch.text, lang);
      let settled = false;
      pr.then(() => { settled = true; }, () => { settled = true; });
      await Promise.race([pr.catch(() => {}), sleep(250)]);
      if (gen !== this.gen) return 'canceled';
      if (!settled) this._set('loading'); // the audio is not ready yet (the first sentence, or this computer is too slow)
      let clip;
      try { clip = await pr; } catch (e) { return gen === this.gen ? 'fail:' + ((e && e.message) || e) : 'canceled'; }
      if (gen !== this.gen) return 'canceled';
      let ctx;
      try {
        ctx = this.neural.context();
        if (ctx.state !== 'running') await Promise.race([ctx.resume(), sleep(300)]);
      } catch (e) { return 'fail:' + ((e && e.message) || e); }
      if (ctx.state !== 'running') return 'blocked'; // the browser wants a click before it plays sound
      this._set('playing');
      return new Promise((resolve) => {
        let done = false, timer = null;
        const src = ctx.createBufferSource();
        const buf = ctx.createBuffer(1, clip.data.length, clip.sr);
        buf.copyToChannel(clip.data, 0);
        src.buffer = buf;
        const fin = (r) => {
          if (done) return;
          done = true; clearTimeout(timer);
          try { src.onended = null; src.stop(); } catch (e) { /* already stopped */ }
          try { src.disconnect(); } catch (e) { /* ignore */ }
          if (this._abort === fin) this._abort = null;
          if (this._np && this._np.src === src) this._np = null;
          resolve(r);
        };
        src.onended = () => fin('end');
        const ms = (clip.data.length / clip.sr) * 1000;
        const watch = () => { timer = setTimeout(() => { if (done) return; if (ctx.state === 'running') fin('end'); else watch(); }, ms * 1.5 + 2500); }; // the "ended" event got lost
        this._abort = fin;
        this._np = { ctx, src, paused: false };
        src.connect(ctx.destination);
        src.start();
        this._startedAt = Date.now();
        watch();
      });
    }

    _fail(msg) { this._halt(); this._set('error'); this._emit('error', msg); }

    // Speaks one sentence. Resolves 'end' | 'canceled' | 'blocked' | 'stuck' | 'error:<code>'.
    async _speak(gen, ch, lang, voice) {
      const since = this.t.afterCancel - (Date.now() - this._lastCancel); // Chrome drops an utterance that is spoken right after cancel()
      if (since > 0) { await sleep(since); if (gen !== this.gen) return 'canceled'; }
      const cfg = this.cfg() || {};
      const rate = clamp(Number(cfg.rate) || 1, 0.5, 2);
      const from = this.resumeAt > 0 && this.resumeAt < ch.text.length ? this.resumeAt : 0;
      const text = ch.text.slice(from);
      this.bound = from;
      return new Promise((resolve) => {
        let done = false, started = false, timer = null;
        const fin = (r) => {
          if (done) return;
          done = true; clearTimeout(timer);
          if (this._abort === fin) this._abort = null;
          resolve(r);
        };
        const perSec = (CJK.test(text) ? 5 : 13) * rate;
        const arm = (ms) => {
          clearTimeout(timer);
          timer = setTimeout(() => {
            if (done) return;
            if (!started) { try { this.synth.cancel(); } catch (e) { /* ignore */ } return fin('stuck'); }
            let speaking = true;
            try { speaking = !!this.synth.speaking; } catch (e) { /* assume it does */ }
            if (!speaking) return fin('end');                 // the "end" event got lost
            try { this.synth.cancel(); } catch (e) { /* ignore */ }
            fin('stuck');
          }, ms);
        };
        const u = new this.U(text);
        try {
          u.lang = (voice && voice.lang) || lang || 'en';
          if (voice) u.voice = voice;
          u.rate = rate; u.pitch = 1; u.volume = 1;
        } catch (e) { /* read-only property on an odd engine */ }
        u.onstart = () => { started = true; this._startedAt = Date.now(); arm((text.length / perSec) * 2000 + this.t.stuckBase); };
        u.onboundary = (ev) => {
          if (typeof ev.charIndex === 'number' && (ev.name === undefined || ev.name === 'word')) this.bound = from + ev.charIndex;
          if (started) arm(((text.length - (this.bound - from)) / perSec) * 2000 + this.t.stuckBase);
        };
        u.onend = () => fin('end');
        u.onerror = (ev) => {
          const e = ev && ev.error;
          if (e === 'canceled' || e === 'interrupted') return fin('canceled');
          if (e === 'not-allowed') return fin('blocked');
          fin('error:' + (e || 'unknown'));
        };
        this._u = u;                                           // Chrome stops delivering events to an utterance nobody references
        this._abort = fin;
        arm(this.t.start);
        try {
          if (this.synth.paused) this.synth.resume();          // somebody paused the queue: nothing would ever play
          this.synth.speak(u);
        } catch (e) { fin('error:synthesis-failed'); }
      });
    }
  }

  function failText(code) {
    if (code === 'network') return 'This voice needs an internet connection. Pick an offline voice in the popup (Settings, Voice) or reconnect.';
    if (code === 'stuck') return 'The voice stopped responding. Try another voice in the popup (Settings, Voice).';
    return 'The voice could not speak this text (' + code + '). Try another voice in the popup (Settings, Voice).';
  }

  STT.speech = {
    supported: () => !!(g.speechSynthesis && g.SpeechSynthesisUtterance),
    clean, chunkText, unwrap, sentenceRanges, splitLong,
    rankVoices, voiceCandidates, savedVoice, voiceLabel, voiceLangs, langMatch, loadVoices, moreVoices, sample,
    Reader,
    RATES: [0.8, 1, 1.2, 1.4, 1.6],
    // the next speed in the cycle after `rate`
    nextRate(rate) { const r = STT.speech.RATES; return r.find((x) => x > rate + 0.01) || r[0]; }
  };
})(globalThis);
