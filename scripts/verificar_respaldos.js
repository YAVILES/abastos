'use strict';
// Auditoría de respaldos: comprueba que las copias existen, son recientes, están completas y SE PUEDEN RESTAURAR.
//
//   node --no-warnings scripts/verificar_respaldos.js                     revisa la última copia de cada empresa y de la plataforma
//   node --no-warnings scripts/verificar_respaldos.js --restaurar-prueba  además restaura cada copia en una carpeta temporal y abre la base con el código de la app
//   node --no-warnings scripts/verificar_respaldos.js --max-horas 30      antigüedad máxima aceptada de la última copia (por defecto 26)
//   node --no-warnings scripts/verificar_respaldos.js --json              salida en JSON (para otros sistemas de monitoreo)
//
// Código de salida: 0 todo en orden, 1 hay fallos (copia ausente, vieja, dañada, alterada o que no restaura), 2 solo advertencias.
// Se corre en el servidor con el mismo DATA_DIR del sistema. Conviene programarlo cada día (ver docs/SEGURIDAD_SERVIDOR.md).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const D = require('../db');
const P = require('../plataforma');
const R = require('../respaldo');

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const valor = (n, def) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : def; };
const MAX_HORAS = Number(valor('--max-horas', 26));
const RESTAURAR = flag('--restaurar-prueba');
const JSON_OUT = flag('--json');

const hallazgos = [];   // { empresa, nivel: 'fallo' | 'aviso' | 'ok', texto }
const nota = (empresa, nivel, texto) => hallazgos.push({ empresa, nivel, texto });

function conteoVivo(slug) {
  if (!slug) return null;
  return D.conEmpresa(slug, () => Object.fromEntries(R.TABLAS_CLAVE.map((t) => { try { return [t, D.get(`SELECT COUNT(*) AS n FROM ${t}`).n]; } catch { return [t, null]; } })));
}

function probarRestauracion(slug, copia) {
  // Se copia a una carpeta temporal y un proceso aparte abre la base con el código real de la aplicación (esquema, migraciones y consultas)
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'abasto-restauracion-'));
  try {
    fs.mkdirSync(path.join(tmp, 'empresas'), { recursive: true });
    fs.copyFileSync(copia, path.join(tmp, slug ? path.join('empresas', slug + '.db') : 'plataforma.db'));
    const codigo = slug
      ? `const D=require(${JSON.stringify(path.join(__dirname, '..', 'db'))});D.conEmpresa(${JSON.stringify(slug)},()=>{const a=D.get("SELECT COUNT(*) AS n FROM usuarios WHERE rol='admin' AND activo=1").n;const p=D.get('SELECT COUNT(*) AS n FROM productos').n;const v=D.get('SELECT COUNT(*) AS n FROM ventas').n;console.log(JSON.stringify({admins:a,productos:p,ventas:v}))})`
      : `const {DatabaseSync}=require('node:sqlite');const d=new DatabaseSync(${JSON.stringify(path.join(tmp, 'plataforma.db'))});console.log(JSON.stringify({empresas:d.prepare('SELECT COUNT(*) AS n FROM empresas').get().n,operadores:d.prepare('SELECT COUNT(*) AS n FROM operadores').get().n}))`;
    const r = spawnSync(process.execPath, ['--no-warnings', '-e', codigo], { env: { ...process.env, DATA_DIR: tmp }, encoding: 'utf8', timeout: 60000 });
    if (r.status !== 0) return { ok: false, error: (r.stderr || '').split('\n').filter(Boolean).pop() || 'el proceso terminó con error' };
    return { ok: true, datos: JSON.parse(r.stdout.trim().split('\n').pop()) };
  } catch (e) { return { ok: false, error: e.message }; }
  finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

const destinos = P.listaSlugs().map((s) => ({ slug: s, nombre: s })).concat([{ slug: null, nombre: '_plataforma' }]);
for (const { slug, nombre } of destinos) {
  const dir = path.join(R.RAIZ(), nombre);
  const copias = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort() : [];
  if (!copias.length) { nota(nombre, 'fallo', 'No hay ninguna copia de respaldo'); continue; }
  const ultima = copias[copias.length - 1], archivo = path.join(dir, ultima);
  const horas = (Date.now() - fs.statSync(archivo).mtimeMs) / 3600000;
  if (horas > MAX_HORAS) nota(nombre, 'fallo', `La última copia (${ultima}) tiene ${Math.round(horas)} horas; el máximo aceptado es ${MAX_HORAS}`);
  else nota(nombre, 'ok', `Última copia: ${ultima} (hace ${Math.round(horas)} h); hay ${copias.length} guardadas`);
  if (copias.length < 3) nota(nombre, 'aviso', `Solo hay ${copias.length} copia(s) guardada(s): con tan poco historial un error que pase inadvertido unos días no se puede deshacer`);

  const m = R.leerManifiesto(archivo);
  if (!m) nota(nombre, 'aviso', 'La copia no tiene manifiesto (es de una versión anterior): se verificará, pero no se puede comprobar si fue alterada');
  else if (m.sha256 !== R.sha256(archivo)) nota(nombre, 'fallo', 'La huella SHA-256 de la copia no coincide con su manifiesto: el archivo cambió o se dañó después de crearse');
  else nota(nombre, 'ok', 'Huella SHA-256 coincide con el manifiesto');

  const v = R.verificarArchivo(archivo, { requeridas: slug ? R.BASICAS_EMPRESA : R.BASICAS_PLATAFORMA });
  if (!v.ok) nota(nombre, 'fallo', 'La copia no pasa la verificación: ' + (v.error || v.detalle.join('; ') || v.fk_rotas + ' referencias rotas'));
  else nota(nombre, 'ok', `Integridad SQLite correcta, ${v.tablas} tablas, sin referencias rotas`);

  // Comparación con la base viva: una copia con muchísimas menos filas que la viva delata un respaldo vacío o truncado
  if (slug && v.ok) {
    const vivo = conteoVivo(slug);
    for (const t of ['usuarios', 'productos', 'ventas']) {
      const enCopia = v.filas[t], enVivo = vivo[t];
      if (enCopia == null || enVivo == null) continue;
      if (enVivo > 20 && enCopia < enVivo * 0.5) nota(nombre, 'aviso', `La copia tiene ${enCopia} filas en «${t}» y la base viva ${enVivo}: revisa si el respaldo está incompleto o si hubo un borrado masivo`);
    }
  }
  if (RESTAURAR && v.ok) {
    const pr = probarRestauracion(slug, archivo);
    if (!pr.ok) nota(nombre, 'fallo', 'La restauración de prueba falló: ' + pr.error);
    else nota(nombre, 'ok', 'Restauración de prueba correcta: ' + JSON.stringify(pr.datos));
  }
}

// Espacio en disco donde viven los datos y los respaldos
try {
  const fsd = fs.statfsSync(D.DATA_DIR), libre = fsd.bavail * fsd.bsize, total = fsd.blocks * fsd.bsize;
  const pct = total ? Math.round((libre / total) * 100) : null;
  if (libre < 500 * 1024 * 1024 || (pct != null && pct < 10)) nota('_disco', 'aviso', `Queda poco espacio en el disco de datos: ${(libre / 1073741824).toFixed(1)} GB libres (${pct} %)`);
  else nota('_disco', 'ok', `Espacio libre en el disco de datos: ${(libre / 1073741824).toFixed(1)} GB (${pct} %)`);
} catch { /* statfs no disponible */ }

const fallos = hallazgos.filter((h) => h.nivel === 'fallo').length, avisos = hallazgos.filter((h) => h.nivel === 'aviso').length;
if (JSON_OUT) console.log(JSON.stringify({ fecha: new Date().toISOString(), data_dir: D.DATA_DIR, respaldos: R.RAIZ(), max_horas: MAX_HORAS, restauracion_probada: RESTAURAR, fallos, avisos, hallazgos }, null, 2));
else {
  console.log(`\nAuditoría de respaldos · ${new Date().toISOString().slice(0, 16).replace('T', ' ')} · ${R.RAIZ()}${RESTAURAR ? ' · con restauración de prueba' : ''}\n`);
  let ult = null;
  for (const h of hallazgos) { if (h.empresa !== ult) { console.log(h.empresa); ult = h.empresa; } console.log(`  ${h.nivel === 'ok' ? '✓' : h.nivel === 'aviso' ? '!' : '✗'} ${h.texto}`); }
  console.log(`\nResultado: ${fallos ? 'FALLA' : avisos ? 'CON ADVERTENCIAS' : 'EN ORDEN'} (${fallos} fallo(s), ${avisos} advertencia(s))${RESTAURAR ? '' : '. Agrega --restaurar-prueba para probar también la restauración'}\n`);
}
process.exit(fallos ? 1 : avisos ? 2 : 0);
