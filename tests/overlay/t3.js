const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
async function T(qs, sl='auto', tl='en', fmt='html'){
  const p = new URLSearchParams(); qs.forEach(q=>p.append('q',q));
  const r = await fetch(`https://translate.googleapis.com/translate_a/t?client=gtx&sl=${sl}&tl=${tl}&dt=t&format=${fmt}`,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:p.toString()});
  return r.json();
}
(async()=>{
  const qs=['Hola, ¿cómo estás?','Je ne sais pas ce que tu veux dire.','Ich habe keine Ahnung, wovon du sprichst.','Mi piace molto questo libro.'];
  console.log('batch auto', JSON.stringify(await T(qs)));
  console.log('packed', JSON.stringify(await T([qs.map((q,i)=>`<p i="${i}">${q}</p>`).join('')])));
  for (const q of qs) console.log('single', JSON.stringify(await T([q])));
  console.log('batch auto two', JSON.stringify(await T([qs[1],qs[2]])));
})();
