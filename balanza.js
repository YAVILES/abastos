'use strict';
// Etiquetas de balanza (charcutería, carnicería, frutería) y consulta de precios.
//
// Una balanza con impresora de etiquetas imprime un EAN-13 que NO identifica un producto empacado, sino una pesada:
//
//     2  900003  01190  5
//     │    │       │    └ dígito de control (EAN-13)
//     │    │       └ valor de la pesada: aquí 01190 = 11,90 $ (también puede ser el peso: 01040 = 1,040 kg)
//     │    └ código del producto en la balanza (PLU): 900003 = CARNE
//     └ prefijo 2: los códigos que empiezan por 2 están reservados por GS1 para uso interno y de peso variable
//
// El mismo producto sale con un código distinto en cada pesada porque el valor cambia. Por eso el sistema separa las dos cosas:
// el PLU identifica el producto y el valor se convierte en cantidad y monto. La forma de leer la etiqueta se configura en
// Parámetros › Balanza; los valores por defecto corresponden a las etiquetas de la balanza que usa Abasto (prefijo 2, PLU de 6 dígitos,
// valor de 5 dígitos en centavos de dólar).
const D = require('./db');
const L = require('./lib');

const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const r6 = (n) => Math.round(Number(n) * 1e6) / 1e6;
const err = (s, m) => { throw new L.HttpError(s, m); };
const digitos = (c) => String(c == null ? '' : c).trim();

// Dígito de control EAN-13 de los primeros 12 dígitos
function digitoEan13(d12) {
  let s = 0;
  for (let i = 0; i < 12; i++) s += Number(d12[i]) * (i % 2 ? 3 : 1);
  return (10 - (s % 10)) % 10;
}
// Los PLU se comparan sin ceros a la izquierda: «000123» y «123» son el mismo
const normalizarPlu = (v) => { const d = String(v == null ? '' : v).replace(/\D/g, '').replace(/^0+/, ''); return d || null; };

const prefijosDe = (cfg) => String(cfg.prefijos || '').split(/[\s,;]+/).map((x) => x.replace(/\D/g, '')).filter(Boolean);
// Validación de la configuración (la usa también la ruta que la guarda)
function problemaConfig(cfg) {
  const pref = prefijosDe(cfg);
  if (!pref.length) return 'Indica al menos un prefijo (por ejemplo 2)';
  for (const p of pref) if (p.length > 3) return 'Cada prefijo puede tener hasta 3 dígitos';
  if (![0, 1, 2, 3].includes(Number(cfg.decimales_valor))) return 'Los decimales del valor deben ser 0, 1, 2 o 3';
  if (!['precio', 'peso'].includes(cfg.valor)) return 'El valor de la etiqueta debe ser «precio» o «peso»';
  if (!(Number(cfg.largo_plu) >= 1) || !(Number(cfg.largo_valor) >= 1)) return 'El largo del código de producto y del valor debe ser al menos 1';
  for (const p of pref) if (p.length + Number(cfg.largo_plu) + Number(cfg.largo_valor) + 1 !== 13) return `Con el prefijo ${p}, el producto (${cfg.largo_plu}) y el valor (${cfg.largo_valor}) deben sumar 12 dígitos y dejar el último para el control`;
  return null;
}

// Interpreta un código como etiqueta de balanza. Devuelve null si no tiene esa forma, { invalido } si la tiene pero está mal leída,
// o { plu, valor_crudo, prefijo } si es una etiqueta correcta.
function parsear(codigo, cfg = D.param('balanza')) {
  if (!cfg.activa) return null;
  const c = digitos(codigo);
  if (!/^\d{13}$/.test(c)) return null;
  if (problemaConfig(cfg)) return null;
  const prefijo = prefijosDe(cfg).find((p) => c.startsWith(p));
  if (!prefijo) return null;
  if (cfg.validar_digito && digitoEan13(c.slice(0, 12)) !== Number(c[12])) return { invalido: 'El dígito de control de la etiqueta no coincide: la lectura quedó incompleta. Vuelve a escanearla.' };
  const iPlu = prefijo.length, iVal = iPlu + Number(cfg.largo_plu);
  return { prefijo, plu: normalizarPlu(c.slice(iPlu, iVal)) || '0', valor_crudo: Number(c.slice(iVal, iVal + Number(cfg.largo_valor))) };
}

// Convierte el valor de la etiqueta en monto y cantidad con el precio actual del producto
function medir(parsed, p, cfg = D.param('balanza')) {
  const escala = 10 ** Number(cfg.decimales_valor);
  const valor = parsed.valor_crudo / escala;
  if (cfg.valor === 'precio') {
    if (!(p.precio_usd > 0)) err(409, `«${p.nombre}» no tiene precio de venta: no se puede calcular el peso de esta etiqueta`);
    const monto = r2(valor);
    // La cantidad se calcula para que cantidad × precio dé exactamente el monto impreso en la etiqueta
    let cantidad = r6(monto / p.precio_usd);
    for (let i = 0; i < 6 && r2(cantidad * p.precio_usd) !== monto; i++) cantidad = r6(cantidad + (r2(cantidad * p.precio_usd) < monto ? 1 : -1) * 1e-6);
    return { monto_usd: monto, cantidad, por: 'precio' };
  }
  return { monto_usd: r2(valor * p.precio_usd), cantidad: r6(valor), por: 'peso' };
}

const buscarPor = (campo, valor) => D.get(`SELECT * FROM productos WHERE ${campo}=?`, valor);

// Encuentra el producto de un código leído (código de barras, código interno o etiqueta de balanza).
// Devuelve { id, etiqueta } donde etiqueta es null para un código normal.
function localizar(codigo) {
  const c = digitos(codigo);
  if (!c) err(400, 'Indica el código');
  const normal = D.get('SELECT p.* FROM productos p WHERE p.activo=1 AND (p.id=(SELECT producto_id FROM codigos_barra WHERE codigo=?) OR p.codigo=?)', c, c);
  if (normal) return { id: normal.id, etiqueta: null };
  const cfg = D.param('balanza');
  const et = parsear(c, cfg);
  if (!et) err(404, 'Código no registrado: ' + c);
  if (et.invalido) err(400, et.invalido);
  const p = buscarPor('plu', et.plu);
  if (!p) err(404, `La etiqueta de balanza trae el producto ${et.plu}, que no está asignado a ningún producto. Asígnalo en Productos › «Código de balanza (PLU)».`);
  if (!p.activo) err(409, `El producto «${p.nombre}» está inactivo`);
  const m = medir(et, p, cfg);
  return { id: p.id, etiqueta: { plu: et.plu, ...m, unidad: p.unidad_venta, codigo_leido: c } };
}

// Consulta de precio para la pantalla del cliente y para la caja: no exige tener una venta abierta.
// «texto» puede ser un código de barras, una etiqueta de balanza o parte del nombre.
function consultar(texto, { interno = false } = {}) {
  const t = digitos(texto);
  if (!t) err(400, 'Escribe o escanea un producto');
  const j = L.jornadaAbierta() || L.ultimaTasa();
  const tasa = j ? Number(j.tasa_usd_ves) : null;
  const base = { tasa_usd_ves: tasa, fecha_tasa: j ? (j.fecha || null) : null };
  const forma = (p, etiqueta) => {
    const stock = D.get('SELECT COALESCE(SUM(cantidad),0) AS s FROM inventario_movimientos WHERE producto_id=?', p.id).s;
    const disp = stock - L.reservadoDe(p.id);
    const mayor = L.precioMayor(p);
    return {
      id: p.id, codigo: p.codigo, nombre: p.nombre, marca: p.marca, presentacion: p.presentacion, unidad_venta: p.unidad_venta,
      precio_usd: p.precio_usd, precio_ves: tasa ? r2(p.precio_usd * tasa) : null,
      mayor: mayor > 0 ? { unidad: p.unidad_compra, unidades: p.factor, precio_usd: mayor, precio_ves: tasa ? r2(mayor * tasa) : null } : null,
      disponible: disp > 0,
      ...(interno ? { existencia: Math.round(disp * 1000) / 1000 } : {}),
      etiqueta: etiqueta ? { monto_usd: etiqueta.monto_usd, monto_ves: tasa ? r2(etiqueta.monto_usd * tasa) : null, cantidad: etiqueta.cantidad, unidad: etiqueta.unidad, por: etiqueta.por } : null
    };
  };
  // ¿parece un código? (solo dígitos, o dígitos con letras sin espacios y de al menos 6 caracteres)
  if (/^[0-9A-Za-z\-_.]{6,}$/.test(t) && /\d/.test(t)) {
    try {
      const loc = localizar(t);
      const p = D.get('SELECT * FROM productos WHERE id=?', loc.id);
      if (!(p.precio_usd > 0)) return { ...base, tipo: 'sin_precio', producto: { nombre: p.nombre } };
      return { ...base, tipo: 'producto', producto: forma(p, loc.etiqueta) };
    } catch (e) {
      if (e instanceof L.HttpError && e.status === 404) return { ...base, tipo: 'no_encontrado', codigo: t, mensaje: e.message };
      if (e instanceof L.HttpError && e.status < 500) return { ...base, tipo: 'error', codigo: t, mensaje: e.message };
      throw e;
    }
  }
  const like = `%${t.replace(/[%_]/g, '')}%`;
  const filas = D.all('SELECT * FROM productos WHERE activo=1 AND precio_usd>0 AND (nombre LIKE ? OR marca LIKE ?) ORDER BY nombre LIMIT 8', like, like);
  return { ...base, tipo: 'lista', productos: filas.map((p) => forma(p, null)) };
}

// Para probar la configuración sin vender: qué dice una etiqueta, aunque su producto no esté asignado todavía
function probar(codigo) {
  const cfg = D.param('balanza');
  const c = digitos(codigo);
  if (!c) err(400, 'Escribe o escanea el código de la etiqueta');
  const et = parsear(c, cfg);
  if (!et) return { es_etiqueta: false, mensaje: /^\d{13}$/.test(c) ? 'Ese código no empieza por ningún prefijo de balanza configurado: se trata como un código de barras normal.' : 'No es un EAN-13 de 13 dígitos: se trata como un código de barras normal.' };
  if (et.invalido) return { es_etiqueta: true, valida: false, mensaje: et.invalido };
  const p = buscarPor('plu', et.plu);
  const escala = 10 ** Number(cfg.decimales_valor);
  const r = { es_etiqueta: true, valida: true, prefijo: et.prefijo, plu: et.plu, valor: et.valor_crudo / escala, valor_es: cfg.valor, producto: p ? { id: p.id, nombre: p.nombre, precio_usd: p.precio_usd, unidad: p.unidad_venta } : null };
  if (p && p.precio_usd > 0) Object.assign(r, medir(et, p, cfg));
  return r;
}

module.exports = { digitoEan13, normalizarPlu, parsear, medir, localizar, consultar, probar, problemaConfig, prefijosDe };
