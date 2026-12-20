const { load } = require('./bgharness');
const x = load();
const esc = x.escHtml;
const tl = process.argv[2] || 'en';
const cases = [
 'Escríbenos a soporte_tecnico@mi-empresa.co.uk o visita www.mi-empresa.com/ayuda_en_linea/FAQ.html hoy mismo.',
 String.raw`Descarga el archivo C:UsuariosJuanDocumentosinforme_final.docx y ábrelo.`,
 'Llama al +34 600 123 456 o al (555) 123-4567 antes de las 5pm.',
 'Síguenos en @mi_cuenta y usa #VeranoSinFin para participar. Versión v2.3.1-beta.',
 'La temperatura es de 25°C, la distancia 5 km y el peso 70 kg. Tamaño: 1024x768 px.',
 'Reserva ahora en https://reservas.ejemplo.es/hotel?id=123&lang=es&utm_source=mail y obtén 20% de descuento.',
 'Código de oferta: ABC-123-XYZ válido hasta 31/12/2025. Referencia: #4482-A.',
 'La ecuación es E = mc^2 y la fórmula H2O es agua. SELECT * FROM users WHERE id = 5;',
 'Dr. García y la Sra. López llegaron a las 9:00 a.m. al Hospital San José.',
];
(async () => {
  const r = await x.translateTexts(cases.map(esc), 'auto', tl, 'html', 'high');
  cases.forEach((c, i) => console.log(c, '\n   =>', r.translations[i]));
})();
