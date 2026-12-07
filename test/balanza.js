'use strict';
// Etiquetas de balanza (EAN-13 de peso variable) y consulta de precios. Los códigos de las pruebas son los de las etiquetas reales de charcutería.
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'abasto-balanza-'));
const assert = require('node:assert/strict');
const D = require('../db');
const L = require('../lib');
const Bal = require('../balanza');

const falla = (fn, status, re) => { try { fn(); } catch (e) { assert.equal(e.status, status, e.message); if (re) assert.match(e.message, re); return; } assert.fail('debía fallar'); };
// Arma una etiqueta: prefijo + PLU + valor + dígito de control
const etiqueta = (plu, valor, pref = '2') => { const d = pref + String(plu).padStart(6, '0') + String(valor).padStart(5, '0'); return d + Bal.digitoEan13(d); };

D.conEmpresa('bal-test', () => {
  D.inicializar({ adminClave: 'x12345678' });
  const nuevo = (codigo, nombre, precio, plu, uv = 'kg') => D.insert('INSERT INTO productos(codigo,nombre,unidad_venta,costo_usd,precio_usd,plu,creado) VALUES(?,?,?,?,?,?,?)', codigo, nombre, uv, 1, precio, plu, D.ahora());
  const carne = nuevo('CARNE', 'Carne', 11.40, '900003'), hueso = nuevo('HUESO', 'Hueso rojo', 3.30, '900006'), costilla = nuevo('COSTILLA', 'Costilla', 5.00, '900005');
  const sinPrecio = nuevo('SINP', 'Sin precio', 0, '900010');
  const inactivo = nuevo('INACT', 'Inactivo', 4, '900011'); D.run('UPDATE productos SET activo=0 WHERE id=?', inactivo);
  for (const [id, n] of [[carne, 20], [hueso, 5], [costilla, 0.5]]) L.mov(id, 'inventario_inicial', n, 1, 'carga', 'producto', id, 'test', null);
  const ketchup = D.insert('INSERT INTO productos(codigo,nombre,unidad_venta,costo_usd,precio_usd,creado) VALUES(?,?,?,?,?,?)', 'KET', 'Salsa de tomate 397 g', 'unidad', 1.5, 2.2, D.ahora());
  D.run('INSERT INTO codigos_barra(codigo,producto_id,principal) VALUES(?,?,1)', '7591919000014', ketchup);

  // 1. El dígito de control coincide con el de las tres etiquetas fotografiadas
  assert.equal(etiqueta(900003, 1190), '2900003011905');
  assert.equal(etiqueta(900006, 290), '2900006002900');
  assert.equal(etiqueta(900005, 1540), '2900005015406');

  // 2. Cada etiqueta separa el producto (PLU) de lo pesado: el mismo producto con otro monto es otro código pero el mismo producto
  let r = Bal.localizar('2900003011905');
  assert.equal(r.id, carne); assert.equal(r.etiqueta.plu, '900003'); assert.equal(r.etiqueta.monto_usd, 11.9); assert.equal(r.etiqueta.por, 'precio');
  assert.ok(Math.abs(r.etiqueta.cantidad - 11.9 / 11.4) < 1e-5, 'cantidad = monto / precio por kg');
  assert.equal(Math.round(r.etiqueta.cantidad * 11.4 * 100) / 100, 11.9, 'cantidad × precio da exactamente el monto de la etiqueta');
  const otra = Bal.localizar(etiqueta(900003, 2345));
  assert.equal(otra.id, carne, 'otra pesada del mismo producto, otro código, mismo producto'); assert.equal(otra.etiqueta.monto_usd, 23.45);
  assert.equal(Bal.localizar('2900006002900').id, hueso); assert.equal(Bal.localizar('2900006002900').etiqueta.monto_usd, 2.9);
  r = Bal.localizar('2900005015406'); assert.equal(r.id, costilla); assert.equal(r.etiqueta.monto_usd, 15.4); assert.equal(r.etiqueta.cantidad, 3.08);

  // 3. Un código de barras normal, aunque empiece por 2, tiene prioridad; los normales siguen igual
  assert.equal(Bal.localizar('7591919000014').id, ketchup); assert.equal(Bal.localizar('7591919000014').etiqueta, null);
  assert.equal(Bal.localizar('KET').id, ketchup, 'por código interno');
  D.run('INSERT INTO codigos_barra(codigo,producto_id,principal) VALUES(?,?,0)', '2900003011905', ketchup);
  assert.equal(Bal.localizar('2900003011905').id, ketchup, 'un producto registrado con ese código exacto gana a la interpretación como etiqueta');
  D.run("DELETE FROM codigos_barra WHERE codigo='2900003011905'");

  // 4. Errores claros
  falla(() => Bal.localizar('2900003011906'), 400, /dígito de control/);
  falla(() => Bal.localizar(etiqueta(999999, 100)), 404, /no está asignado/);
  falla(() => Bal.localizar(etiqueta(900011, 100)), 409, /inactivo/);
  falla(() => Bal.localizar(etiqueta(900010, 100)), 409, /no tiene precio/);
  falla(() => Bal.localizar('7599999999999'), 404, /no registrado/);
  falla(() => Bal.localizar('   '), 400);

  // 5. Los ceros a la izquierda del PLU no importan
  assert.equal(Bal.normalizarPlu('000123'), '123'); assert.equal(Bal.normalizarPlu('900003'), '900003'); assert.equal(Bal.normalizarPlu('000'), null);

  // 6. Configuración: etiquetas que traen el peso en gramos en lugar del precio
  D.setParam('balanza', { ...D.param('balanza'), valor: 'peso', decimales_valor: 3 });
  r = Bal.localizar(etiqueta(900003, 1040));
  assert.equal(r.etiqueta.cantidad, 1.04); assert.equal(r.etiqueta.monto_usd, 11.86); assert.equal(r.etiqueta.por, 'peso');
  D.setParam('balanza', { ...D.param('balanza'), valor: 'precio', decimales_valor: 2 });
  assert.match(Bal.problemaConfig({ ...D.param('balanza'), largo_plu: 5 }) || '', /sumar 12/);
  assert.match(Bal.problemaConfig({ ...D.param('balanza'), prefijos: '' }) || '', /prefijo/);
  assert.equal(Bal.problemaConfig(D.param('balanza')), null);
  D.setParam('balanza', { ...D.param('balanza'), activa: false });
  falla(() => Bal.localizar('2900003011905'), 404, /no registrado/);
  D.setParam('balanza', { ...D.param('balanza'), activa: true });
  D.setParam('balanza', { ...D.param('balanza'), validar_digito: false });
  assert.equal(Bal.localizar('2900003011906').id, carne, 'sin validar el dígito de control, la etiqueta se acepta');
  D.setParam('balanza', { ...D.param('balanza'), validar_digito: true });

  // 7. Consulta de precio (caja y pantalla de clientes)
  D.run("INSERT INTO jornadas(fecha,estado,tasa_usd_ves,tasa_eur_usd,fuente,usuario_apertura,abierta_en) VALUES(?,?,?,?,?,?,?)", D.hoy(), 'abierta', 100, 1.1, 'BCV', 'test', D.ahora());
  let c = Bal.consultar('2900003011905');
  assert.equal(c.tipo, 'producto'); assert.equal(c.producto.nombre, 'Carne'); assert.equal(c.producto.precio_usd, 11.4); assert.equal(c.producto.precio_ves, 1140);
  assert.equal(c.producto.etiqueta.monto_usd, 11.9); assert.equal(c.producto.etiqueta.monto_ves, 1190); assert.equal(c.producto.disponible, true);
  assert.equal(c.producto.existencia, undefined, 'la pantalla pública no muestra la existencia exacta');
  assert.equal(Bal.consultar('2900003011905', { interno: true }).producto.existencia, 20, 'la caja sí');
  assert.equal(Bal.consultar('2900005015406').producto.disponible, true);
  D.run('UPDATE productos SET precio_usd=2.2 WHERE id=?', ketchup);
  c = Bal.consultar('7591919000014'); assert.equal(c.producto.precio_ves, 220); assert.equal(c.producto.etiqueta, null); assert.equal(c.producto.disponible, false, 'sin existencia aparece como no disponible');
  assert.equal(Bal.consultar('7591919999999').tipo, 'no_encontrado');
  assert.equal(Bal.consultar('2900003011906').tipo, 'error');
  assert.equal(Bal.consultar('900010-A').tipo, 'no_encontrado');
  assert.match(Bal.consultar(etiqueta(900010, 100)).mensaje, /no tiene precio/);
  D.run('INSERT INTO codigos_barra(codigo,producto_id,principal) VALUES(?,?,1)', '7591919000021', sinPrecio);
  assert.equal(Bal.consultar('7591919000021').tipo, 'sin_precio', 'un producto sin precio no inventa uno');
  c = Bal.consultar('carn'); assert.equal(c.tipo, 'lista'); assert.deepEqual(c.productos.map((p) => p.nombre), ['Carne']);
  assert.equal(Bal.consultar('zzzz').productos.length, 0);
  falla(() => Bal.consultar(''), 400);

  // 8. Probar etiquetas desde Parámetros
  let t = Bal.probar('2900003011905');
  assert.equal(t.es_etiqueta, true); assert.equal(t.plu, '900003'); assert.equal(t.valor, 11.9); assert.equal(t.producto.nombre, 'Carne'); assert.equal(t.monto_usd, 11.9);
  t = Bal.probar(etiqueta(900777, 500)); assert.equal(t.producto, null, 'el producto aún no está asignado');
  assert.equal(Bal.probar('7591919000014').es_etiqueta, false);
  assert.equal(Bal.probar('2900003011906').valida, false);
});
console.log('  balanza: etiquetas de peso variable (PLU y valor), prioridad de códigos normales, configuración y consulta de precios OK');
