'use strict';
// Restaura la base de UNA empresa desde una copia de respaldo. Es una operación de emergencia: se hace con el servicio DETENIDO.
//
//   node --no-warnings scripts/restaurar_respaldo.js <empresa> <fecha|archivo>                       simulacro: verifica la copia y muestra qué haría
//   node --no-warnings scripts/restaurar_respaldo.js <empresa> <fecha|archivo> --aplicar --servicio-detenido
//
// <fecha> es AAAA-MM-DD (busca la copia de ese día en DATA_DIR/respaldos/<empresa>/) o la ruta de un archivo .db (por ejemplo una copia traída de otro lado).
// Antes de reemplazar nada guarda la base actual en DATA_DIR/respaldos/_manual/ (para poder deshacer), verifica la copia elegida y, al terminar,
// comprueba que la base restaurada abre bien. Todo lo hecho en el sistema DESPUÉS de esa copia se pierde: ventas, pagos y movimientos posteriores.
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const D = require('../db');
const R = require('../respaldo');

const args = process.argv.slice(2);
const [slug, origen] = args.filter((a) => !a.startsWith('--'));
const APLICAR = args.includes('--aplicar');
const salir = (m, c = 1) => { console.error(m); process.exit(c); };
if (!slug || !origen) salir('Uso: node --no-warnings scripts/restaurar_respaldo.js <empresa> <fecha|archivo> [--aplicar --servicio-detenido]');
if (!D.validarSlug(slug)) salir('Código de empresa inválido');

const destino = path.join(D.EMP_DIR, slug + '.db');
const copia = /^\d{4}-\d{2}-\d{2}$/.test(origen) ? path.join(R.RAIZ(), slug, origen + '.db') : path.resolve(origen);
if (!fs.existsSync(copia)) salir(`No existe la copia ${copia}`);

const v = R.verificarArchivo(copia);
const m = R.leerManifiesto(copia);
console.log(`\nEmpresa: ${slug}\nBase actual: ${destino}${fs.existsSync(destino) ? '' : ' (no existe)'}\nCopia elegida: ${copia} (${(fs.statSync(copia).size / 1024).toFixed(0)} KB, ${fs.statSync(copia).mtime.toISOString().slice(0, 16).replace('T', ' ')})`);
if (m) console.log(`Manifiesto: ${m.sha256 === R.sha256(copia) ? 'la huella SHA-256 coincide' : 'LA HUELLA NO COINCIDE: la copia cambió después de crearse'}`);
else console.log('Manifiesto: no tiene (copia de una versión anterior o traída de otro lado)');
console.log(`Verificación: ${v.ok ? 'integridad correcta' : 'FALLA: ' + (v.error || v.detalle.join('; ') || v.fk_rotas + ' referencias rotas')}`);
console.log('Contenido de la copia: ' + Object.entries(v.filas).map(([t, n]) => `${t} ${n}`).join(', '));
if (!v.ok) salir('\nLa copia no está sana: no se restaura. Prueba con una copia de otro día.');
if (m && m.sha256 !== R.sha256(copia)) salir('\nLa copia fue alterada o se dañó en el disco: no se restaura.');

if (!APLICAR) { console.log('\nSIMULACRO: no se cambió nada. Para restaurar de verdad: detén el servicio y agrega --aplicar --servicio-detenido'); process.exit(0); }
if (!args.includes('--servicio-detenido')) salir('\nAgrega --servicio-detenido para confirmar que el servicio de la aplicación está detenido (por ejemplo: systemctl stop abasto). Restaurar con el sistema en marcha dañaría la base.');

const marca = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const dirManual = path.join(R.RAIZ(), '_manual'); fs.mkdirSync(dirManual, { recursive: true, mode: 0o700 });
let guardada = null;
if (fs.existsSync(destino)) {
  guardada = path.join(dirManual, `${slug}-antes-de-restaurar-${marca}.db`);
  try { const act = new DatabaseSync(destino); try { act.exec(`VACUUM INTO '${guardada.replace(/'/g, "''")}'`); } finally { act.close(); } }
  catch (e) { fs.copyFileSync(destino, guardada); console.log('La base actual no se pudo abrir (' + e.message + '); se guardó el archivo tal cual.'); }
  console.log(`\nBase actual guardada en ${guardada}`);
}
const tmp = destino + '.restaurando';
fs.copyFileSync(copia, tmp);
for (const ext of ['-wal', '-shm']) { try { fs.unlinkSync(destino + ext); } catch {} }   // restos del registro de la base anterior: mezclarlos con la copia la corrompería
fs.renameSync(tmp, destino);
try { fs.chmodSync(destino, 0o600); } catch {}
const despues = R.verificarArchivo(destino);
if (!despues.ok) salir(`\nLa base restaurada no pasa la verificación (${despues.error || despues.detalle.join('; ')}). La anterior sigue guardada en ${guardada || '(no había)'}.`);
console.log(`Restaurada. Verificación correcta: ${Object.entries(despues.filas).slice(0, 5).map(([t, n]) => `${t} ${n}`).join(', ')}`);
console.log('Las sesiones abiertas se perdieron: todos deben iniciar sesión de nuevo. Ahora inicia el servicio y revisa el sistema.\n');
