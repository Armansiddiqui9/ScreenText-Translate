'use strict';
// Test-image definitions (dev only). Each case renders HTML in headless Chrome, then gen.js applies "scan" effects.
// truth: [{ role: 'header'|'heading'|'body'|'meta', text }]  -- expected paragraphs (reading order is NOT enforced).
// A body entry is ONE paragraph: it must come back as exactly one OCR paragraph (merged where it flows over lines/pages,
// split from its neighbours). Role is only checked for 'header' and 'heading'.

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// soft hyphens (Spanish-ish V|CV syllable breaks) so justified text breaks words at line ends like a printed book
const shy = (s) => esc(s).replace(/\p{L}{7,}/gu, (w) => w.replace(/([aeiouáéíóú])([^aeiouáéíóúy\s])(?=[aeiouáéíóú])/g, (m, a, b, off) => (off >= 2 && off <= w.length - 4 ? a + '&shy;' + b : m)));

const PAPER = '#f0e4c8';

/* ───────────── texts ───────────── */
const NOVEL = [
  'Cuando llegaron al valle, la tarde ya empezaba a caer sobre los tejados de pizarra y el humo de las chimeneas subía recto, como si nadie en el pueblo se atreviera a respirar. Lucía detuvo el carro junto a la fuente y miró a su alrededor sin decir nada. Todo estaba exactamente donde ella lo recordaba, salvo las personas, que parecían haberse vuelto más pequeñas y más silenciosas durante los años de su ausencia.',
  'En la casa grande, la que había pertenecido a su abuelo, las ventanas estaban cerradas con tablones y el jardín se había convertido en una maraña de zarzas. Una gallina caminaba con indiferencia por el umbral. Lucía pensó que la casa también la estaba mirando, con ese rencor tranquilo de las cosas que han esperado demasiado tiempo a que alguien regrese.',
  'Aquella noche cenaron pan duro y queso en la cocina de una vecina que se negó a cobrarles nada. La mujer hablaba sin parar de la cosecha, de las deudas, de un hijo que se había marchado a la ciudad y no escribía nunca. Lucía asentía de vez en cuando, pero su atención estaba puesta en el sonido de la lluvia contra los cristales, que había empezado a caer con una puntualidad casi ofensiva.',
  'Durante los días siguientes se dedicó a limpiar las habitaciones una por una. Encontró cartas atadas con cintas descoloridas, un reloj que se había detenido a las cuatro y diez, y un cuaderno de tapas negras en el que su abuelo había anotado, con una letra minuciosa y temblorosa, los nombres de todos los que habían cruzado el puente durante el último invierno.',
  'Al principio no le dio importancia. Los nombres eran los de cualquier aldea: campesinos, pastores, un par de arrieros, la viuda del molinero. Pero a medida que pasaba las páginas advirtió que algunos estaban tachados con una sola raya firme, y que junto a cada uno de ellos había una fecha y una palabra que no lograba descifrar del todo, escrita siempre con la misma tinta rojiza.',
  'El párroco, un hombre menudo que olía a cera y a tabaco, la recibió en la sacristía con una cortesía excesiva. Escuchó su pregunta sin parpadear y luego se puso a ordenar unos papeles que no necesitaban ningún orden. Dijo que su abuelo había sido un hombre piadoso, que los tiempos eran difíciles y que algunas cosas era mejor dejarlas descansar bajo la tierra donde estaban.',
  'Lucía salió de la iglesia con la sensación de haber tocado un hilo del que no convenía tirar. Sin embargo, mientras cruzaba la plaza, comprendió que ya era demasiado tarde para olvidarlo. Había leído los nombres, había visto las fechas, y en algún lugar de su memoria una voz muy antigua empezaba a repetir, con paciencia infinita, las sílabas que no había sabido leer.',
  'Esa misma semana subió hasta el puente, a pesar del frío y de las advertencias de la vecina. El río bajaba crecido, color de barro, arrastrando ramas y espuma. Se apoyó en la baranda de piedra y esperó, sin saber muy bien qué esperaba, hasta que las campanas dieron las seis y una niña descalza apareció al otro lado, inmóvil, mirándola con unos ojos demasiado serios.',
  'La niña no dijo una palabra. Levantó la mano, señaló el agua y volvió a bajarla. Después dio media vuelta y echó a correr por el sendero que llevaba al molino. Lucía se quedó un rato más junto a la baranda, con el corazón golpeándole las costillas, convencida de que acababa de recibir una respuesta a una pregunta que todavía no había formulado.',
  'Los habitantes del valle tenían una manera particular de callar. No era el silencio de quien no tiene nada que decir, sino el de quien ha decidido con mucho cuidado qué cosas se pueden pronunciar en voz alta. Lucía aprendió a reconocerlo en los gestos, en las pausas, en la forma en que las conversaciones se desviaban hacia el tiempo o el precio del trigo cada vez que ella entraba en una tienda.',
  'Pasaron tres semanas antes de que se atreviera a abrir el último cajón del escritorio. Dentro había un mapa dibujado a mano, doblado en ocho partes, con una cruz sobre el molino abandonado y una frase al margen: «Aquí termina lo que yo empecé». La tinta era fresca. Alguien había estado allí después de la muerte de su abuelo.',
  'Guardó el mapa en el bolsillo del abrigo, apagó la lámpara y se quedó sentada en la oscuridad, escuchando la casa. Crujían las vigas, goteaba una cañería en algún lugar del sótano, y debajo de todos esos ruidos familiares latía otro, apenas perceptible, como el de una respiración contenida detrás de una pared demasiado delgada.'
];

const DIALOG_DASH = [
  ['n', 'Lucía encontró a Mateo en el establo, afilando una guadaña con movimientos lentos y precisos.'],
  ['d', '—¿Qué haces aquí tan tarde? —preguntó él sin levantar la vista.'],
  ['d', '—Buscarte.'],
  ['d', '—¿Para qué?'],
  ['d', '—Para que me digas la verdad sobre el puente.'],
  ['n', 'Mateo dejó la piedra sobre el banco y se limpió las manos en el delantal. Tardó tanto en contestar que Lucía creyó que no lo haría.'],
  ['d', '—No hay nada que decir —murmuró al fin.'],
  ['d', '—Mientes. Mi abuelo lo escribió todo en ese cuaderno.'],
  ['d', '—Si te lo cuento —dijo él, bajando la voz— ya no podrás irte nunca.'],
  ['d', '—Nunca he pensado en irme.'],
  ['d', '—Sí.'],
  ['d', '—¿Sí qué?'],
  ['d', '—Sí que has pensado en irte. Todos lo pensamos.'],
  ['n', 'Afuera empezó a ladrar un perro y luego otro. Mateo se asomó por la rendija de la puerta y volvió a cerrarla con cuidado.'],
  ['d', '—Mañana, al amanecer —susurró—. Ven sola.'],
  ['d', '—¿Y si no voy?'],
  ['d', '—Entonces te enterarás de la peor manera.']
];

const DIALOG_GUILL = [
  ['d', '«¿Vienes a la fiesta?», preguntó Marta.'],
  ['d', '«No lo sé. Estoy muy cansado», respondió Javier.'],
  ['d', '«Siempre dices lo mismo».'],
  ['d', '«Porque siempre es verdad».'],
  ['d', '«Venga, solo una hora».'],
  ['d', '«Está bien, pero a las once me voy».'],
  ['d', '«¡Perfecto! Te recojo a las nueve».'],
  ['d', '«¿Y quién más va?»'],
  ['d', '«Los de siempre. Y Laura, si consigue salir del trabajo».'],
  ['d', '«Ah».'],
  ['d', '«¿Qué pasa con Laura?»'],
  ['d', '«Nada. Absolutamente nada».'],
  ['d', '«Javier…»'],
  ['d', '«Te he dicho que nada. Nos vemos a las nueve».']
];

const DIALOG_EN = [
  ['n', 'The kitchen was quiet except for the ticking of the clock above the stove.'],
  ['d', '"Did you hear that?" Anna whispered.'],
  ['d', '"Hear what?"'],
  ['d', '"Footsteps. On the stairs."'],
  ['d', '"It\'s an old house, it makes noises."'],
  ['d', '"Not like that, Tom."'],
  ['n', 'He put his cup down and listened. For a moment there was nothing, and then, very clearly, a door closed upstairs.'],
  ['d', '"Stay here," he said.'],
  ['d', '"No way. I\'m coming with you."'],
  ['d', '"Fine. But keep behind me."']
];

const RUNON = 'y entonces fui a la tienda de la esquina porque me hacía falta pan y también leche y el señor de siempre me dijo que ya no quedaba nada de pan pero que podía esperar un rato porque estaban a punto de sacar una hornada nueva así que me senté en el banco de fuera y me puse a mirar a la gente pasar y vi a la vecina del tercero con su perro que no deja de ladrar a nadie y luego pasó un chico en bicicleta que casi se choca con un coche y el coche pitó y el chico se cayó pero se levantó enseguida y se rió y siguió pedaleando como si nada y yo pensé que la vida es así a veces te caes y te levantas y sigues y luego salió el panadero con el pan caliente y me lo dio en una bolsa de papel y me dijo que invitaba la casa porque era mi cumpleaños y yo no sabía que se acordaba y le di las gracias y volví a casa caminando despacio con el pan debajo del brazo y el olor del pan me hizo acordar de cuando era pequeño y mi abuela hacía pan los domingos en el horno de leña del patio y nos dejaba a los niños amasar un trocito cada uno y luego lo cocía con el resto y era el mejor pan del mundo aunque estuviera un poco quemado por abajo y cuando llegué a casa mi madre ya había puesto la mesa y me estaba esperando con una sonrisa y una tarta pequeña con una vela encendida en el centro y todos cantaron aunque desafinaban mucho y yo apagué la vela y pedí un deseo que no voy a contar a nadie porque si lo cuento no se cumple';

const LANG_TEXT = {
  en: {
    title: 'The Old Lighthouse',
    paras: [
      'For almost forty years the lighthouse at the end of the bay had stood empty, its white paint peeling in long strips and its great lamp covered with a canvas that the wind had torn to ribbons. The villagers avoided it, not out of superstition exactly, but because nobody could remember anymore why they had stopped going there.',
      'When Helen inherited the keeper\'s cottage from an aunt she had never met, she expected a few damp rooms and a pile of unpaid bills. Instead she found a table laid for two, a kettle still warm on the stove, and a logbook whose last entry was dated this very morning.'
    ]
  },
  es: {
    title: 'El faro abandonado',
    paras: [
      'Durante casi cuarenta años el faro del fondo de la bahía había permanecido vacío, con la pintura blanca desprendida en largas tiras y la gran lámpara cubierta por una lona que el viento había desgarrado. Los vecinos lo evitaban, no tanto por superstición como porque ya nadie recordaba por qué habían dejado de acercarse.',
      'Cuando Elena heredó la casa del farero de una tía a la que nunca había conocido, esperaba encontrar unas cuantas habitaciones húmedas y un montón de facturas sin pagar. En cambio halló una mesa puesta para dos, una tetera todavía caliente sobre la cocina y un cuaderno de bitácora cuya última anotación era de aquella misma mañana.'
    ]
  },
  fr: {
    title: 'Le phare abandonné',
    paras: [
      'Pendant presque quarante ans, le phare du fond de la baie était resté vide, sa peinture blanche s\'écaillant en longues bandes et sa grande lampe recouverte d\'une bâche que le vent avait mise en lambeaux. Les villageois l\'évitaient, non par superstition exactement, mais parce que personne ne se souvenait plus pourquoi on avait cessé de s\'y rendre.',
      'Lorsque Hélène hérita de la maison du gardien, léguée par une tante qu\'elle n\'avait jamais rencontrée, elle s\'attendait à quelques pièces humides et à une pile de factures impayées. Elle trouva à la place une table dressée pour deux, une bouilloire encore chaude sur le poêle et un journal de bord dont la dernière entrée datait du matin même.'
    ]
  },
  de: {
    title: 'Der verlassene Leuchtturm',
    paras: [
      'Fast vierzig Jahre lang hatte der Leuchtturm am Ende der Bucht leer gestanden, die weiße Farbe blätterte in langen Streifen ab, und die große Lampe war mit einer Plane bedeckt, die der Wind in Fetzen gerissen hatte. Die Dorfbewohner mieden ihn, nicht aus Aberglauben, sondern weil sich niemand mehr erinnern konnte, warum sie aufgehört hatten, dorthin zu gehen.',
      'Als Helene das Wärterhaus von einer Tante erbte, die sie nie kennengelernt hatte, erwartete sie ein paar feuchte Zimmer und einen Stapel unbezahlter Rechnungen. Stattdessen fand sie einen für zwei Personen gedeckten Tisch, einen noch warmen Wasserkessel auf dem Herd und ein Logbuch, dessen letzter Eintrag von diesem Morgen stammte.'
    ]
  }
};

/* ───────────── HTML helpers ───────────── */
const baseCss = (extra = '') => `*{box-sizing:border-box;margin:0;padding:0}html,body{background:${PAPER}}body{font-family:Georgia,'Times New Roman',serif;color:#1d1a16}${extra}`;
const doc = (css, body, lang = 'es') => `<!doctype html><html lang="${lang}"><meta charset="utf-8"><style>${css}</style><body>${body}</body></html>`;

/* ───────────── cases ───────────── */
const cases = [];

// (a) two-page Spanish spread: running header, page numbers, heading, paragraph flowing left page -> right page, hyphenation
function spreadCase(id, o) {
  const css = baseCss(`
    #sheet{position:relative;width:${o.w}px;height:${o.h}px;overflow:hidden;background:
      linear-gradient(90deg,rgba(60,40,10,0) 0%,rgba(60,40,10,.10) 46%,rgba(60,40,10,.38) 50%,rgba(60,40,10,.10) 54%,rgba(60,40,10,0) 100%),${PAPER}}
    #rot{position:absolute;inset:-40px;transform:rotate(${o.rot || 0}deg)}
    #cols{position:absolute;left:${o.mx + 40}px;top:${o.top + 40}px;width:${o.w - 2 * o.mx}px;height:${o.h - o.top - o.bottom}px;column-count:2;column-gap:${o.gap}px;column-fill:auto;
      font-size:${o.fs}px;line-height:${o.lh}px;text-align:justify;hyphens:manual}
    #cols p{text-indent:1.6em;margin:0}
    #cols h2{font-size:${Math.round(o.fs * 1.55)}px;text-align:center;text-indent:0;font-weight:bold;margin:${o.lh * 0.5}px 0 ${o.lh * 1.3}px;line-height:${Math.round(o.lh * 1.4)}px}
    .hd{position:absolute;font-size:${Math.round(o.fs * 0.78)}px;letter-spacing:.12em;text-transform:uppercase;white-space:pre}
    .pn{position:absolute;font-size:${o.fs}px}
  `);
  const L = o.mx + 40, mid = o.w / 2 + 40 + o.gap / 2, colW = (o.w - 2 * o.mx - o.gap) / 2;
  const hdr = o.hdrNum
    ? `<div class="hd" style="left:${L}px;top:${o.top - o.lh * 1.4 + 40}px;width:${colW}px;display:flex;justify-content:space-between"><span>12</span><span>El camino de las sombras</span></div>
       <div class="hd" style="left:${mid}px;top:${o.top - o.lh * 1.4 + 40}px;width:${colW}px;display:flex;justify-content:space-between"><span>Lucía Ramos</span><span>13</span></div>`
    : `<div class="hd" style="left:${L}px;top:${o.top - o.lh * 1.4 + 40}px;width:${colW}px;text-align:center">El camino de las sombras</div>
       <div class="hd" style="left:${mid}px;top:${o.top - o.lh * 1.4 + 40}px;width:${colW}px;text-align:center">Capítulo tercero</div>
       <div class="pn" style="left:${L}px;top:${o.h - o.bottom + o.lh * 0.8 + 40}px;width:${colW}px;text-align:center">12</div>
       <div class="pn" style="left:${mid}px;top:${o.h - o.bottom + o.lh * 0.8 + 40}px;width:${colW}px;text-align:center">13</div>`;
  const heading = 'III. La llegada al valle';
  const html = doc(css, `<div id="sheet"><div id="rot">${hdr}<div id="cols"><h2>${esc(heading)}</h2></div></div></div>`);
  return {
    id, w: o.w, h: o.h, lang: 'spa', ocrLang: 'spa', html, effects: o.effects || { blur: 0.7, noise: 7, jpeg: 0.82 },
    desc: `two-page spread ${o.w}x${o.h}, font ${o.fs}/${o.lh}px${o.rot ? ', rotated ' + o.rot + 'deg' : ''}`,
    fill: { sel: '#cols', paras: NOVEL, shy },
    truthPrefix: o.hdrNum
      ? [{ role: 'header', text: '12 EL CAMINO DE LAS SOMBRAS' }, { role: 'header', text: 'LUCÍA RAMOS 13' }]
      : [{ role: 'header', text: 'EL CAMINO DE LAS SOMBRAS' }, { role: 'header', text: 'CAPÍTULO TERCERO' }, { role: 'header', text: '12' }, { role: 'header', text: '13' }],
    heading
  };
}
cases.push(spreadCase('spread_es', { w: 1900, h: 1250, mx: 90, gap: 150, top: 150, bottom: 120, fs: 23, lh: 33, hdrNum: false }));
cases.push(spreadCase('spread_es_small', { w: 1500, h: 1000, mx: 70, gap: 120, top: 120, bottom: 90, fs: 17, lh: 24, hdrNum: true, effects: { blur: 0.8, noise: 9, jpeg: 0.78 } }));
cases.push(spreadCase('spread_es_skew', { w: 1500, h: 1000, mx: 70, gap: 120, top: 120, bottom: 90, fs: 17, lh: 25, hdrNum: true, rot: 0.35, effects: { blur: 0.8, noise: 9, jpeg: 0.78 } }));

// (b) dialogue pages
function dialogCase(id, o) {
  const css = baseCss(`
    #pg{width:${o.w}px;height:${o.h}px;padding:${o.pad}px;font-size:${o.fs}px;line-height:${o.lh}px;${o.just ? 'text-align:justify;' : ''}hyphens:manual}
    p{margin:0 0 ${o.gapPx}px;text-indent:${o.indent}em}
  `);
  const body = o.turns.map(([k, t]) => `<p>${shy(t)}</p>`).join('');
  return {
    id, w: o.w, h: o.h, lang: o.lang || 'spa', ocrLang: o.ocrLang || 'spa', html: doc(css, `<div id="pg">${body}</div>`, o.htmlLang || 'es'),
    desc: o.desc, effects: o.effects || { blur: 0.6, noise: 6, jpeg: 0.84 },
    truth: o.turns.map(([k, t]) => ({ role: 'body', text: t, dialog: k === 'd' }))
  };
}
cases.push(dialogCase('dlg_es_dash', { w: 1000, h: 940, pad: 60, fs: 25, lh: 36, gapPx: 0, indent: 1.2, just: true, turns: DIALOG_DASH, desc: 'Spanish dialogue, em-dash turns, no paragraph gaps, first-line indent, justified' }));
cases.push(dialogCase('dlg_es_guill', { w: 900, h: 640, pad: 50, fs: 24, lh: 34, gapPx: 0, indent: 0, turns: DIALOG_GUILL, desc: 'Spanish «comillas latinas» turns, ragged right, no gaps, short replies' }));
cases.push(dialogCase('dlg_en_quotes', { w: 900, h: 620, pad: 50, fs: 24, lh: 34, gapPx: 6, indent: 1.2, turns: DIALOG_EN, lang: 'eng', ocrLang: 'eng', htmlLang: 'en', desc: 'English "quoted" dialogue with narration' }));

// (c) vague / unformatted
cases.push({
  id: 'vague_runon', w: 1000, h: 700, lang: 'spa', ocrLang: 'spa', desc: 'one huge run-on block, no punctuation (expect a split at ~1200 chars max)',
  html: doc(baseCss('#b{width:1000px;padding:40px 60px;font-size:22px;line-height:31px}'), `<div id="b">${esc(RUNON)}</div>`),
  effects: { blur: 0.6, noise: 6, jpeg: 0.84 }, maxChars: 1200,
  truth: [{ role: 'body', text: RUNON, huge: true }]
});
const LIST = ['leche entera', 'huevos grandes', 'pan integral', 'manzanas rojas', 'arroz', 'detergente para la ropa', 'tomates', 'queso fresco', 'café molido', 'papel higiénico', 'aceite de oliva', 'yogures naturales'];
cases.push({
  id: 'vague_list', w: 700, h: 640, lang: 'spa', ocrLang: 'spa', desc: 'lowercase shopping list with "- " markers, ragged short lines, no punctuation (each line is one item)',
  html: doc(baseCss('#b{padding:36px 50px;font-size:26px;line-height:42px;font-family:"Comic Sans MS","Segoe Print",cursive}'), `<div id="b">${LIST.map((x) => `<div>- ${esc(x)}</div>`).join('')}</div>`),
  effects: { blur: 0.6, noise: 6, jpeg: 0.84 },
  truth: LIST.map((t) => ({ role: 'body', text: '- ' + t }))
});
cases.push({
  id: 'vague_caps', w: 1000, h: 700, lang: 'spa', ocrLang: 'spa', desc: 'ALL CAPS warning sign (large bold) + small sentence',
  html: doc(`*{margin:0;box-sizing:border-box}body{background:#2b2b2b;font-family:Arial,Helvetica,sans-serif}#s{margin:40px;border:14px solid #f5c400;background:#fff;height:620px;padding:30px;text-align:center}
    .a{font-size:96px;font-weight:900;color:#c00;line-height:110px}.b{font-size:64px;font-weight:bold;color:#111;line-height:76px;margin-top:24px}.c{font-size:56px;font-weight:bold;color:#111;line-height:66px;margin-top:30px}.d{font-size:26px;color:#333;margin-top:34px;line-height:34px}`,
    `<div id="s"><div class="a">ATENCIÓN</div><div class="b">PROHIBIDO EL PASO</div><div class="c">SOLO PERSONAL AUTORIZADO</div><div class="d">Zona en obras. Utilice el desvío por la calle Mayor.</div></div>`),
  effects: { blur: 0.5, noise: 5, jpeg: 0.86 },
  truth: [{ role: 'any', text: 'ATENCIÓN' }, { role: 'any', text: 'PROHIBIDO EL PASO' }, { role: 'any', text: 'SOLO PERSONAL AUTORIZADO' }, { role: 'any', text: 'Zona en obras. Utilice el desvío por la calle Mayor.' }]
});
cases.push({
  id: 'vague_mixed', w: 1000, h: 1000, lang: 'spa', ocrLang: 'spa', desc: 'flyer: mixed sizes on a coloured background',
  html: doc(`*{margin:0;box-sizing:border-box}body{background:linear-gradient(160deg,#1d3b6e,#2a6f97 60%,#e9a23b);font-family:Verdana,Arial,sans-serif;color:#fff;width:1000px;height:1000px;padding:60px;text-align:center}
    h1{font-size:92px;line-height:100px;letter-spacing:2px}h2{font-size:44px;margin-top:26px;font-weight:normal;font-style:italic}.p{font-size:27px;line-height:40px;margin:46px auto 0;width:760px;text-align:left}.f{font-size:17px;margin-top:70px;opacity:.9}`,
    `<h1>FIESTA DEL PUEBLO</h1><h2>Música, comida y baile para toda la familia</h2><div class="p">Este año la fiesta empezará el sábado a las seis de la tarde en la plaza mayor. Habrá puestos de comida tradicional, juegos para los niños y un concierto de la banda municipal. La entrada es libre y gratuita para todos los vecinos.</div><div class="f">Organiza: Ayuntamiento de Villanueva · Más información en el teléfono 555 123 456</div>`),
  effects: { blur: 0.5, noise: 5, jpeg: 0.85 },
  truth: [{ role: 'any', text: 'FIESTA DEL PUEBLO' }, { role: 'any', text: 'Música, comida y baile para toda la familia' },
    { role: 'any', text: 'Este año la fiesta empezará el sábado a las seis de la tarde en la plaza mayor. Habrá puestos de comida tradicional, juegos para los niños y un concierto de la banda municipal. La entrada es libre y gratuita para todos los vecinos.' },
    { role: 'any', text: 'Organiza: Ayuntamiento de Villanueva · Más información en el teléfono 555 123 456' }]
});
const PHOTO_BG = 'radial-gradient(circle at 20% 30%,#f7b267 0,rgba(247,178,103,0) 35%),radial-gradient(circle at 80% 20%,#f4845f 0,rgba(244,132,95,0) 40%),radial-gradient(circle at 55% 90%,#27476e 0,rgba(39,71,110,0) 55%),linear-gradient(180deg,#3d5a80 0%,#98c1d9 45%,#e0a96d 70%,#2b2d42 100%)';
cases.push({
  id: 'vague_photo', w: 1100, h: 700, lang: 'spa', ocrLang: 'spa', desc: 'text over a coloured photo-like background (white with shadow + dark on light)',
  html: doc(`*{margin:0;box-sizing:border-box}body{width:1100px;height:700px;background:${PHOTO_BG};position:relative;font-family:Arial,sans-serif}
    .w{position:absolute;left:80px;top:90px;width:700px;font-size:44px;font-weight:bold;color:#fff;text-shadow:2px 2px 6px rgba(0,0,0,.8);line-height:56px}
    .k{position:absolute;left:420px;top:470px;width:600px;font-size:30px;color:#14213d;line-height:42px;font-weight:600}`,
    `<div class="w">El mar siempre vuelve a la orilla, aunque nadie lo espere.</div><div class="k">Fotografía tomada en la costa norte durante el último verano.</div>`),
  effects: { blur: 0.8, noise: 10, jpeg: 0.8 },
  truth: [{ role: 'any', text: 'El mar siempre vuelve a la orilla, aunque nadie lo espere.' }, { role: 'any', text: 'Fotografía tomada en la costa norte durante el último verano.' }]
});
cases.push({
  id: 'vague_meme', w: 900, h: 700, lang: 'spa', ocrLang: 'spa', desc: 'meme: white Impact caption with black outline, top and bottom, over a photo-like background',
  html: doc(`*{margin:0;box-sizing:border-box}body{width:900px;height:700px;background:${PHOTO_BG};position:relative;font-family:Impact,'Arial Black',sans-serif}
    .m{position:absolute;left:20px;right:20px;text-align:center;color:#fff;font-size:68px;line-height:72px;text-transform:uppercase;-webkit-text-stroke:3px #000;paint-order:stroke fill;letter-spacing:1px}`,
    `<div class="m" style="top:20px">cuando te dicen que</div><div class="m" style="bottom:20px">mañana es lunes otra vez</div>`),
  effects: { blur: 0.7, noise: 9, jpeg: 0.78 },
  truth: [{ role: 'any', text: 'CUANDO TE DICEN QUE' }, { role: 'any', text: 'MAÑANA ES LUNES OTRA VEZ' }]
});

// (d) phone chat screenshot
const CHAT = [
  ['in', 'Hola, ¿estás despierta?', '22:41'],
  ['out', 'Sí, acabo de terminar de cenar. ¿Qué pasa?', '22:41'],
  ['in', 'Mañana tenemos la reunión a las nueve en lugar de las diez.', '22:42'],
  ['out', 'Vale, gracias por avisar.', '22:43'],
  ['in', '¿Puedes traer los informes impresos? Yo me encargo del café.', '22:43'],
  ['out', 'Claro. Además llevaré la presentación en el portátil por si acaso falla el proyector.', '22:45'],
  ['in', 'Perfecto.', '22:45'],
  ['in', 'Nos vemos mañana entonces.', '22:46'],
  ['out', 'Hasta mañana', '22:46']
];
cases.push({
  id: 'chat_ui', w: 780, h: 1500, dpr: 2, vw: 390, vh: 750, lang: 'spa', ocrLang: 'spa', desc: 'phone chat screenshot (390x750 css @2x), bubbles + timestamps + status bar',
  html: doc(`*{margin:0;box-sizing:border-box}body{width:390px;height:750px;background:#e5ddd5;font-family:Roboto,Arial,sans-serif;font-size:15px;position:relative}
    .top{height:56px;background:#075e54;color:#fff;font-size:18px;display:flex;align-items:center;padding:0 16px;font-weight:500}
    .chat{padding:14px 12px;display:flex;flex-direction:column;gap:7px}
    .b{max-width:78%;padding:7px 10px 5px;border-radius:9px;line-height:20px;box-shadow:0 1px 1px rgba(0,0,0,.15)}
    .in{align-self:flex-start;background:#fff}.out{align-self:flex-end;background:#dcf8c6}
    .t{display:block;font-size:11px;color:#667;text-align:right;margin-top:2px}`,
    `<div class="top">Marta López</div><div class="chat">${CHAT.map(([d, t, h]) => `<div class="b ${d}">${esc(t)}<span class="t">${h}</span></div>`).join('')}</div>`),
  effects: { blur: 0.0, noise: 0, jpeg: 0.92 },
  truth: [{ role: 'any', text: 'Marta López' }].concat(CHAT.map(([d, t]) => ({ role: 'body', text: t })), CHAT.map(([d, t, h]) => ({ role: 'meta', text: h, optional: true })))
});

// (e) languages
for (const [code, L] of Object.entries(LANG_TEXT)) {
  const ocrLang = { en: 'eng', es: 'spa', fr: 'fra', de: 'deu' }[code];
  cases.push({
    id: 'lang_' + code, w: 900, h: 760, lang: ocrLang, ocrLang, desc: `${code} prose page: heading + 2 paragraphs`,
    html: doc(baseCss('#pg{padding:50px 60px;font-size:23px;line-height:33px;text-align:justify;hyphens:manual}h2{font-size:34px;text-align:center;margin:0 0 30px;line-height:42px}p{text-indent:1.5em}'),
      `<div id="pg"><h2>${esc(L.title)}</h2>${L.paras.map((p) => `<p>${shy(p)}</p>`).join('')}</div>`, code),
    effects: { blur: 0.6, noise: 6, jpeg: 0.84 },
    truth: [{ role: 'heading', text: L.title }].concat(L.paras.map((t) => ({ role: 'body', text: t })))
  });
}

module.exports = { cases, NOVEL, esc };
