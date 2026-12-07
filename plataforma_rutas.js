'use strict';
// API del panel de la plataforma (/plataforma/): alta de abastos, licencias, pagos y uso.
const D = require('./db');
const P = require('./plataforma');
const { HttpError } = require('./lib');
const { R } = require('./routes');
const S = require('./seguridad');

const err = (s, m) => { throw new HttpError(s, m); };
const global_ = (m, r, fn) => R(m, r, 'global', null, fn);
const plat = (m, r, fn) => R(m, r, 'plat', null, fn);

function limitar(clave) { if (!S.permitir(clave, 6, 60000)) err(429, 'Demasiados intentos. Espera un minuto.'); }

global_('GET', '/api/plataforma/info', () => {
  const unica = P.unica();
  return { unica, multi: P.listaSlugs().length > 1 };
});
global_('POST', '/api/plataforma/login', ({ body, ip }) => {
  limitar('plat|' + ip);
  const quien = String(body.usuario || '').toLowerCase().slice(0, 40), cuenta = 'plat|' + quien;
  const espera = S.bloqueadaPor(cuenta);
  if (espera) { S.logFallo(ip, 'plataforma', quien, 'cuenta_bloqueada'); err(429, `Cuenta bloqueada por demasiados intentos fallidos. Intenta de nuevo en ${S.textoEspera(espera)}.`); }
  const r = P.login(body.usuario, body.clave);
  if (!r) {
    const bloqueada = S.registrarFallo(cuenta);
    S.logFallo(ip, 'plataforma', quien, bloqueada ? 'bloqueada_por_fallos' : 'clave_incorrecta');
    try { P.bitacora(quien || 'desconocido', bloqueada ? 'cuenta_bloqueada' : 'login_fallido', null, { ip }); } catch {}
    err(401, 'Usuario o clave incorrectos');
  }
  S.limpiarFallos(cuenta);
  P.bitacora(r.usuario, 'login', null, { ip });
  return r;
});
plat('POST', '/api/plataforma/logout', ({ token }) => { P.r('DELETE FROM sesiones WHERE token=?', token); return { ok: true }; });
plat('GET', '/api/plataforma/resumen', () => {
  const lista = P.listarEmpresas();
  const activas = lista.filter((e) => ['activa', 'gracia'].includes(e.licencia.estado));
  const hoy = D.hoy();
  const mes = hoy.slice(0, 7);
  const cobrado = P.g("SELECT COALESCE(SUM(monto_usd),0) AS t FROM pagos_licencia WHERE substr(fecha,1,7)=?", mes).t;
  return {
    empresas: lista.length, activas: activas.length, por_vencer: lista.filter((e) => e.licencia.estado === 'activa' && e.licencia.dias_restantes <= 7).length,
    vencidas: lista.filter((e) => ['gracia', 'vencida', 'suspendida'].includes(e.licencia.estado)).length,
    mrr_usd: Math.round(activas.reduce((a, e) => a + e.precio_usd, 0) * 100) / 100, cobrado_mes_usd: Math.round(cobrado * 100) / 100
  };
});
plat('GET', '/api/plataforma/empresas', () => P.listarEmpresas());
plat('POST', '/api/plataforma/empresas', ({ body, operador }) => P.crearEmpresa(body, operador.usuario));
plat('PUT', '/api/plataforma/empresas/:id', ({ params, body, operador }) => {
  const e = P.g('SELECT * FROM empresas WHERE id=?', params.id);
  if (!e) err(404, 'Empresa no encontrada');
  const n = (v, def) => (v == null || v === '' ? def : Number(v));
  if (body.estado && !['activa', 'suspendida'].includes(body.estado)) err(400, 'Estado no válido');
  P.r(`UPDATE empresas SET nombre=?, estado=?, plan=?, precio_usd=?, max_usuarios=?, max_productos=?, max_reconocimientos=?, contacto=?, telefono=?, notas=? WHERE id=?`,
    String(body.nombre || e.nombre).trim(), body.estado || e.estado, body.plan || e.plan, n(body.precio_usd, e.precio_usd), n(body.max_usuarios, e.max_usuarios), n(body.max_productos, e.max_productos),
    n(body.max_reconocimientos, e.max_reconocimientos), body.contacto !== undefined ? body.contacto : e.contacto, body.telefono !== undefined ? body.telefono : e.telefono, body.notas !== undefined ? body.notas : e.notas, e.id);
  P.invalidar(e.slug);
  P.bitacora(operador.usuario, 'empresa_editada', e.slug, { estado: body.estado, plan: body.plan });
  return { ok: true };
});
plat('POST', '/api/plataforma/empresas/:id/pago', ({ params, body, operador }) => P.registrarPago(Number(params.id), body, operador.usuario));
plat('GET', '/api/plataforma/empresas/:id/pagos', ({ params }) => P.q('SELECT * FROM pagos_licencia WHERE empresa_id=? ORDER BY id DESC', params.id));
plat('POST', '/api/plataforma/empresas/:id/clave-admin', ({ params, body, operador }) => {
  const e = P.g('SELECT * FROM empresas WHERE id=?', params.id);
  if (!e) err(404, 'Empresa no encontrada');
  const clave = String(body.clave || '');
  const prob = S.problemaClave(clave, 'admin'); if (prob) err(400, prob);
  D.conEmpresa(e.slug, () => {
    D.run("UPDATE usuarios SET clave_hash=?, activo=1, cambiar_clave=1 WHERE usuario='admin'", D.hashClave(clave));
    D.run("DELETE FROM sesiones WHERE tipo='staff'");
  });
  P.bitacora(operador.usuario, 'clave_admin_restablecida', e.slug, null);
  return { ok: true };
});
// Estado de los respaldos de todas las empresas (última copia, antigüedad, verificación) y ejecución inmediata del ciclo de respaldo
plat('GET', '/api/plataforma/respaldos', () => require('./respaldo').estadoRespaldos());
plat('POST', '/api/plataforma/respaldos/ahora', ({ operador }) => { const n = require('./respaldo').respaldarTodo(); P.bitacora(operador.usuario, 'respaldo_manual', null, { nuevas: n }); return { nuevas: n, ...require('./respaldo').estadoRespaldos() }; });
plat('GET', '/api/plataforma/bitacora', () => P.q('SELECT * FROM bitacora ORDER BY id DESC LIMIT 200'));
