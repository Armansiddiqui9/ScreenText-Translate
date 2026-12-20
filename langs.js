// Shared language table. [Google Translate code, display name, Tesseract OCR code]
(function (g) {
  const L = [
    ['af','Afrikaans','afr'],['sq','Albanian',null],['am','Amharic',null],['ar','Arabic','ara'],['hy','Armenian','hye'],
    ['az','Azerbaijani','aze'],['eu','Basque',null],['be','Belarusian',null],['bn','Bengali','ben'],['bs','Bosnian',null],
    ['bg','Bulgarian','bul'],['ca','Catalan','cat'],['zh-CN','Chinese (Simplified)','chi_sim'],['zh-TW','Chinese (Traditional)','chi_tra'],
    ['hr','Croatian','hrv'],['cs','Czech','ces'],['da','Danish','dan'],['nl','Dutch','nld'],['en','English','eng'],
    ['et','Estonian','est'],['tl','Filipino','fil'],['fi','Finnish','fin'],['fr','French','fra'],['ka','Georgian','kat'],
    ['de','German','deu'],['el','Greek','ell'],['gu','Gujarati','guj'],['he','Hebrew','heb'],['hi','Hindi','hin'],
    ['hu','Hungarian','hun'],['is','Icelandic','isl'],['id','Indonesian','ind'],['it','Italian','ita'],['ja','Japanese','jpn'],
    ['kn','Kannada','kan'],['kk','Kazakh','kaz'],['km','Khmer','khm'],['ko','Korean','kor'],['lo','Lao','lao'],
    ['lv','Latvian','lav'],['lt','Lithuanian','lit'],['ms','Malay','msa'],['ml','Malayalam','mal'],['mr','Marathi','mar'],
    ['mn','Mongolian','mon'],['my','Myanmar (Burmese)','mya'],['ne','Nepali','nep'],['no','Norwegian','nor'],['fa','Persian','fas'],
    ['pl','Polish','pol'],['pt','Portuguese','por'],['pa','Punjabi','pan'],['ro','Romanian','ron'],['ru','Russian','rus'],
    ['sr','Serbian','srp'],['si','Sinhala','sin'],['sk','Slovak','slk'],['sl','Slovenian','slv'],['es','Spanish','spa'],
    ['sw','Swahili','swa'],['sv','Swedish','swe'],['ta','Tamil','tam'],['te','Telugu','tel'],['th','Thai','tha'],
    ['tr','Turkish','tur'],['uk','Ukrainian','ukr'],['ur','Urdu','urd'],['uz','Uzbek','uzb'],['vi','Vietnamese','vie']
  ];
  const ALIAS = { zh: 'zh-CN', 'zh-Hans': 'zh-CN', 'zh-Hant': 'zh-TW', iw: 'he', nb: 'no', nn: 'no', jw: 'id', fil: 'tl' };
  const norm = (c) => {
    if (!c) return null;
    c = String(c).replace('_', '-');
    if (ALIAS[c]) return ALIAS[c];
    if (L.some((x) => x[0] === c)) return c;
    const base = c.split('-')[0];
    return ALIAS[base] || (L.some((x) => x[0] === base) ? base : null);
  };
  g.STT = {
    LANGS: L,
    DEFAULTS: { target: 'en', source: 'auto', pageText: true, imageOcr: true, ocrLang: 'auto', apiKey: '', hoverOriginal: true, keepOnNavigate: true, persistCache: true, autoSites: [],
      voices: {}, voiceRate: 1, offlineVoices: false,
      engine: 'browser', neuralVoice: 'af_heart' }, // read aloud: the voice picked per language, speed (0.5-2), never use online browser voices; engine 'browser' | 'neural' (local AI voice) and its voice
    norm,
    name: (c) => { const k = norm(c); const m = L.find((x) => x[0] === k); return m ? m[1] : c || ''; },
    toTess: (c) => { const k = norm(c); const m = L.find((x) => x[0] === k); return m ? m[2] : null; },
    fromTess: (t) => { const m = L.find((x) => x[2] === t); return m ? m[0] : null; },
    ocrOptions: () => L.filter((x) => x[2]).map((x) => [x[2], x[1]])
  };
})(globalThis);
