'use strict';
// Defensa contra intrusos: IP real del visitante, límites de intentos, bloqueo temporal por cuenta, registro de intentos
// fallidos en un formato que fail2ban entiende, y política de claves. No depende de la base de datos.

// ---------- IP del visitante ----------
// Con un proxy de confianza delante (TRUST_PROXY=1), la IP real es la que ese proxy agregó al FINAL de X-Forwarded-For.
// Lo que viene antes lo escribe el visitante y se puede falsificar: leer el primer valor permitía saltarse el límite de intentos.
// Si hay dos proxies en cadena (por ejemplo Cloudflare y Nginx), se indica TRUST_PROXY_HOPS=2.
function ipDe(req) {
  if (process.env.TRUST_PROXY === '1') {
    const lista = String(req.headers['x-forwarded-for'] || '').split(',').map((x) => x.trim()).filter(Boolean);
    const saltos = Math.max(1, Number(process.env.TRUST_PROXY_HOPS) || 1);
    if (lista.length) return lista[Math.max(0, lista.length - saltos)];
  }
  return String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');   // IPv4 que llega como IPv6: se guarda sin el prefijo para que fail2ban la reconozca
}

// ---------- límite de intentos por clave (ventana deslizante) ----------
const ventanas = new Map();
// Devuelve false cuando ya se alcanzó el máximo dentro de la ventana; si no, registra el intento y devuelve true.
function permitir(clave, max = 6, ms = 60000) {
  const ahora = Date.now();
  const lista = (ventanas.get(clave) || []).filter((t) => ahora - t < ms);
  if (lista.length >= max) { ventanas.set(clave, lista); return false; }
  lista.push(ahora); ventanas.set(clave, lista);
  return true;
}
const olvidar = (clave) => ventanas.delete(clave);

// ---------- bloqueo temporal por cuenta (sin importar desde qué IP se intente) ----------
const fallos = new Map(); // cuenta -> { n, desde, hasta }
const MAX_FALLOS = 5, VENTANA_FALLOS = 15 * 60000, BLOQUEO = 15 * 60000;
// Segundos que faltan para que la cuenta se desbloquee (0 = no está bloqueada)
function bloqueadaPor(cuenta) {
  const f = fallos.get(cuenta);
  if (!f || !f.hasta) return 0;
  const falta = f.hasta - Date.now();
  if (falta <= 0) { fallos.delete(cuenta); return 0; }
  return Math.ceil(falta / 1000);
}
// Cuenta un intento fallido; al quinto en 15 minutos la cuenta queda bloqueada otros 15. Devuelve true si quedó bloqueada.
function registrarFallo(cuenta) {
  const ahora = Date.now();
  let f = fallos.get(cuenta);
  if (!f || ahora - f.desde > VENTANA_FALLOS) f = { n: 0, desde: ahora, hasta: 0 };
  f.n++;
  if (f.n >= MAX_FALLOS) f.hasta = ahora + BLOQUEO;
  fallos.set(cuenta, f);
  return !!f.hasta;
}
const limpiarFallos = (cuenta) => fallos.delete(cuenta);
const textoEspera = (seg) => (seg >= 90 ? `${Math.ceil(seg / 60)} minutos` : `${seg} segundos`);

// Quita de memoria lo vencido, para que un ataque con millones de IPs distintas no la llene.
function podar() {
  const ahora = Date.now();
  for (const [k, l] of ventanas) if (!l.length || ahora - l[l.length - 1] > 120000) ventanas.delete(k);
  for (const [k, f] of fallos) if (f.hasta ? f.hasta < ahora : ahora - f.desde > VENTANA_FALLOS) fallos.delete(k);
}
const tamano = () => ({ ventanas: ventanas.size, cuentas: fallos.size });

// ---------- bitácora de intentos fallidos ----------
// Una línea por intento, con campos fijos: sirve para fail2ban (ver docs/SEGURIDAD_SERVIDOR.md) y para revisar a mano.
const limpio = (v) => String(v == null ? '' : v).replace(/[^\w.@:+\-]/g, '_').slice(0, 60);
function logFallo(ip, area, cuenta, motivo) {
  console.warn(`AUTH_FAIL ip=${limpio(ip)} area=${limpio(area)} cuenta=${limpio(cuenta)} motivo=${limpio(motivo)}`);
}

// ---------- política de claves ----------
const COMUNES = new Set(['admin123', 'admin1234', 'administrador', 'abasto123', 'abasto1234', 'clave123', 'clave1234', 'password', 'password1', 'passw0rd', 'qwerty123', 'qwertyui',
  '12345678', '123456789', '1234567890', '11111111', '00000000', 'contrasena', 'contrasena1', 'cambiame', 'cambiame1', 'bienvenido', 'bienvenido1', 'venezuela', 'venezuela1', 'iloveyou']);
const normal = (c) => String(c).toLowerCase().normalize('NFD').replace(/[^a-z0-9]/g, '');
// Devuelve el motivo por el que una clave no sirve, o null si es aceptable.
function problemaClave(clave, usuario) {
  const c = String(clave == null ? '' : clave);
  if (c.length < 8) return 'La clave debe tener al menos 8 caracteres';
  if (c.length > 128) return 'La clave es demasiado larga (máximo 128 caracteres)';
  if (/^(.)\1+$/.test(c)) return 'La clave no puede ser un solo carácter repetido';
  if ([/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(c)).length < 2) return 'Combina al menos dos tipos de caracteres: minúsculas, mayúsculas, números o símbolos';
  const n = normal(c);
  if (COMUNES.has(n)) return 'Esa clave es demasiado común. Elige otra';
  if (usuario && n === normal(usuario)) return 'La clave no puede ser igual al usuario';
  return null;
}

module.exports = { ipDe, permitir, olvidar, bloqueadaPor, registrarFallo, limpiarFallos, textoEspera, podar, tamano, logFallo, problemaClave, MAX_FALLOS };
