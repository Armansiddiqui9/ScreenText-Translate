async function T(qs, sl='auto', tl='en', fmt='html'){
  const p = new URLSearchParams(); qs.forEach(q=>p.append('q',q));
  const r = await fetch(`https://translate.googleapis.com/translate_a/t?client=gtx&sl=${sl}&tl=${tl}&dt=t&format=${fmt}`,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:p.toString()});
  return r.json();
}
(async()=>{
  const tpl = (a,b,c)=>`Escríbenos a ${a} o visita ${b} hoy mismo, o abre ${c}. Gracias.`;
  const v = {
    spanPH: tpl('<span translate="no">U0</span>','<span translate="no">U1</span>','<span translate="no">U2</span>'),
    spanPH2: tpl('<span translate="no">@0@</span>','<span translate="no">@1@</span>','<span translate="no">@2@</span>'),
    bracket: tpl('[[0]]','[[1]]','[[2]]'),
    xtag: tpl('<x i="0"></x>','<x i="1"></x>','<x i="2"></x>'),
    xtagSelf: tpl('<x i="0"/>','<x i="1"/>','<x i="2"/>'),
    code0: tpl('<code translate="no">0</code>','<code translate="no">1</code>','<code translate="no">2</code>'),
    bs1: 'abre <span translate="no">C:&#92;Usuarios&#92;Juan</span> y a\b',
    bs2: 'abre <span translate="no">C:\uE000Usuarios\uE000Juan</span> y a\uE000b',
  };
  for (const tl of ['en','ru','ja','ar','de']) for (const [k,s] of Object.entries(v)) {
    const r = await T([s],'auto',tl);
    console.log(tl, k, JSON.stringify(r[0][0]));
  }
})();
