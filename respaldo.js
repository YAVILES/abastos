'use strict';
// Respaldo diario automático: una copia consistente (VACUUM INTO) por empresa y de la base de la plataforma.
// Cada copia se VERIFICA antes de darla por buena (integridad de SQLite, claves foráneas, filas por tabla) y deja un
// manifiesto con su huella SHA-256, para poder comprobar más tarde que nadie la alteró ni se dañó en el disco.
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const D = require('./db');
const P = require('./plataforma');

const RAIZ = () => process.env.RESPALDOS_DIR || path.join(D.DATA_DIR, 'respaldos');
const CONSERVAR = () => Math.max(1, Number(process.env.RESPALDOS_CONSERVAR) || 14);
// Cada cuántas horas se renueva la copia del día. Antes se hacía una sola vez al día, al arrancar o a la primera revisión: lo vendido después se perdía si fallaba el disco.
const CADA_HORAS = () => Math.max(1, Number(process.env.RESPALDO_CADA_HORAS) || 6);
const q = (ruta) => `'${ruta.replace(/'/g, "''")}'`;
// Tablas cuyo conteo se guarda en el manifiesto: sirven para comparar una copia con la base viva
const TABLAS_CLAVE = ['usuarios', 'productos', 'clientes', 'ventas', 'venta_detalles', 'pagos', 'inventario_movimientos', 'compras', 'cxc', 'cxp', 'gastos', 'auditoria'];

const sha256 = (archivo) => crypto.createHash('sha256').update(fs.readFileSync(archivo)).digest('hex');

// Abre la copia en modo solo lectura y revisa que sea una base sana y completa.
const BASICAS_EMPRESA = ['usuarios', 'productos'], BASICAS_PLATAFORMA = ['empresas', 'operadores'];
function verificarArchivo(archivo, { requeridas = BASICAS_EMPRESA } = {}) {
  const r = { integridad: false, detalle: [], fk_rotas: 0, filas: {}, tablas: 0, error: null };
  let db;
  try {
    db = new DatabaseSync(archivo, { readOnly: true });
    const ic = db.prepare('PRAGMA integrity_check').all().map((f) => String(Object.values(f)[0]));
    r.integridad = ic.length === 1 && ic[0] === 'ok';
    r.detalle = r.integridad ? [] : ic.slice(0, 5);
    r.fk_rotas = db.prepare('PRAGMA foreign_key_check').all().length;
    const tablas = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((t) => t.name));
    r.tablas = tablas.size;
    for (const t of TABLAS_CLAVE) if (tablas.has(t)) r.filas[t] = db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
    const faltan = requeridas.filter((t) => !tablas.has(t));
    if (faltan.length) { r.integridad = false; r.detalle.push('Faltan tablas básicas: ' + faltan.join(', ')); }
  } catch (e) { r.error = e.message; r.integridad = false; }
  finally { try { db && db.close(); } catch {} }
  r.ok = r.integridad && r.fk_rotas === 0 && !r.error;
  return r;
}

// Copia de la base de la empresa actual sin las sesiones abiertas: quien obtenga la copia no hereda ningún acceso.
function respaldoLimpio(destino) {
  D.run(`VACUUM INTO ${q(destino)}`);
  const db = new DatabaseSync(destino);
  try { db.exec('DELETE FROM sesiones'); } finally { db.close(); }
  try { fs.chmodSync(destino, 0o600); } catch {}
}

const manifiestoDe = (archivoDb) => archivoDb.replace(/\.db$/, '.json');
function leerManifiesto(archivoDb) { try { return JSON.parse(fs.readFileSync(manifiestoDe(archivoDb), 'utf8')); } catch { return null; } }
function escribirManifiesto(archivoDb, empresa, v) {
  const m = { empresa, fecha: path.basename(archivoDb, '.db'), creado: new Date().toISOString(), bytes: fs.statSync(archivoDb).size, sha256: sha256(archivoDb), verificada: v.ok, integridad: v.integridad, fk_rotas: v.fk_rotas, filas: v.filas };
  fs.writeFileSync(manifiestoDe(archivoDb), JSON.stringify(m, null, 2), { mode: 0o600 });
  return m;
}

function podar(dir) {
  const archivos = fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
  for (const f of archivos.slice(0, Math.max(0, archivos.length - CONSERVAR()))) {
    fs.unlinkSync(path.join(dir, f));
    try { fs.unlinkSync(manifiestoDe(path.join(dir, f))); } catch {}
  }
}

const ultimo = { hora: null, hechos: 0, fallos: [] };
function respaldarTodo() {
  const hoy = D.hoy();
  let hechos = 0; const fallos = [];
  const destinos = P.listaSlugs().map((slug) => ({ slug, dir: path.join(RAIZ(), slug) })).concat([{ slug: null, dir: path.join(RAIZ(), '_plataforma') }]);
  for (const { slug, dir } of destinos) {
    const nombre = slug || '_plataforma';
    const destino = path.join(dir, hoy + '.db'), tmp = path.join(dir, hoy + '.tmp');
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      if (fs.existsSync(destino)) {
        // La de hoy ya existe: si le falta el manifiesto (copias de versiones anteriores) se verifica y se completa
        if (!leerManifiesto(destino)) { const v = verificarArchivo(destino, { requeridas: slug ? BASICAS_EMPRESA : BASICAS_PLATAFORMA }); escribirManifiesto(destino, nombre, v); if (!v.ok) throw new Error('la copia existente no pasa la verificación'); }
        // Si es reciente se deja; si pasaron más de CADA_HORAS se renueva (se reemplaza solo después de verificar la nueva)
        if ((Date.now() - fs.statSync(destino).mtimeMs) / 3600000 < CADA_HORAS()) continue;
      }
      try { fs.unlinkSync(tmp); } catch {}
      if (slug) D.conEmpresa(slug, () => respaldoLimpio(tmp));
      else { P.pdb.exec(`VACUUM INTO ${q(tmp)}`); try { fs.chmodSync(tmp, 0o600); } catch {} }
      const v = verificarArchivo(tmp, { requeridas: slug ? BASICAS_EMPRESA : BASICAS_PLATAFORMA });
      if (!v.ok) throw new Error('la copia no pasó la verificación: ' + (v.error || v.detalle.join('; ') || (v.fk_rotas + ' referencias rotas')));
      fs.renameSync(tmp, destino);
      escribirManifiesto(destino, nombre, v);
      podar(dir); hechos++;
    } catch (e) {
      console.error('Respaldo falló para', nombre, e.message);
      fallos.push({ empresa: nombre, error: e.message });
      try { fs.unlinkSync(tmp); } catch {}
    }
  }
  ultimo.hora = new Date().toISOString(); ultimo.hechos = hechos; ultimo.fallos = fallos;
  return hechos;
}

// Estado de los respaldos de cada empresa tal como está en el disco (lo usa el panel de la plataforma y la auditoría)
function estadoRespaldos() {
  const ahora = Date.now();
  const nombres = P.listaSlugs().concat(['_plataforma']);
  return {
    carpeta: RAIZ(), conservar: CONSERVAR(), cada_horas: CADA_HORAS(), ultimo_ciclo: { ...ultimo },
    empresas: nombres.map((n) => {
      const dir = path.join(RAIZ(), n);
      const copias = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort() : [];
      const ult = copias[copias.length - 1];
      const m = ult ? leerManifiesto(path.join(dir, ult)) : null;
      const horas = ult ? Math.round((ahora - fs.statSync(path.join(dir, ult)).mtimeMs) / 3600000) : null;
      return { empresa: n, copias: copias.length, ultima: ult ? ult.replace('.db', '') : null, antiguedad_horas: horas, verificada: m ? !!m.verificada : null, con_manifiesto: !!m, bytes: m ? m.bytes : (ult ? fs.statSync(path.join(dir, ult)).size : null) };
    })
  };
}
module.exports = { BASICAS_EMPRESA, BASICAS_PLATAFORMA, respaldarTodo, RAIZ, verificarArchivo, respaldoLimpio, leerManifiesto, sha256, estadoRespaldos, TABLAS_CLAVE };
