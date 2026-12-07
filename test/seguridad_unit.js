'use strict';
// Piezas de seguridad que no necesitan servidor: IP real detrás de un proxy, bloqueo de cuentas, límite de intentos y política de claves.
const assert = require('node:assert/strict');
const S = require('../seguridad');

const req = (xff, remota = '10.0.0.5') => ({ headers: xff === undefined ? {} : { 'x-forwarded-for': xff }, socket: { remoteAddress: remota } });

// --- IP del visitante ---
delete process.env.TRUST_PROXY;
assert.equal(S.ipDe(req('1.2.3.4')), '10.0.0.5', 'sin proxy de confianza se ignora X-Forwarded-For');
process.env.TRUST_PROXY = '1';
// Nginx agrega la IP real AL FINAL; lo que escribe el atacante queda antes y no se toma en cuenta
assert.equal(S.ipDe(req('9.9.9.9, 203.0.113.7')), '203.0.113.7', 'se toma la IP que agregó el proxy, no la que escribió el visitante');
assert.equal(S.ipDe(req('203.0.113.7')), '203.0.113.7');
assert.equal(S.ipDe(req(undefined)), '10.0.0.5', 'sin cabecera se usa la conexión');
process.env.TRUST_PROXY_HOPS = '2';
assert.equal(S.ipDe(req('9.9.9.9, 198.51.100.1, 172.16.0.3')), '198.51.100.1', 'con dos proxies en cadena se salta uno');
delete process.env.TRUST_PROXY_HOPS; delete process.env.TRUST_PROXY;

// --- límite por ventana ---
for (let i = 0; i < 6; i++) assert.equal(S.permitir('k1', 6, 60000), true);
assert.equal(S.permitir('k1', 6, 60000), false, 'el séptimo intento en la ventana se rechaza');
S.olvidar('k1'); assert.equal(S.permitir('k1', 6, 60000), true);

// --- bloqueo de cuenta: sin importar desde dónde se intente ---
const c = 'staff|prueba|ana';
for (let i = 0; i < S.MAX_FALLOS - 1; i++) assert.equal(S.registrarFallo(c), false);
assert.equal(S.bloqueadaPor(c), 0, 'aún no está bloqueada');
assert.equal(S.registrarFallo(c), true, 'el quinto fallo bloquea');
assert.ok(S.bloqueadaPor(c) > 800 && S.bloqueadaPor(c) <= 900, 'queda bloqueada unos 15 minutos');
S.limpiarFallos(c); assert.equal(S.bloqueadaPor(c), 0);
assert.match(S.textoEspera(45), /45 segundos/); assert.match(S.textoEspera(600), /10 minutos/);

// --- la memoria no crece sin límite ---
for (let i = 0; i < 500; i++) S.permitir('ip' + i, 6, 60000);
assert.ok(S.tamano().ventanas >= 500);
S.podar(); // lo reciente se conserva
assert.ok(S.tamano().ventanas >= 500, 'podar no borra intentos recientes');

// --- política de claves ---
const mal = (c, re, u) => assert.match(S.problemaClave(c, u) || '', re, c);
mal('abc', /8 caracteres/); mal('', /8 caracteres/); mal('aaaaaaaaaa', /repetido/);
mal('abcdefghij', /dos tipos/); mal('12345678', /dos tipos/);
mal('Admin.123', /común/); mal('admin123', /común/); mal('Abasto-123', /común/); mal('Password1', /común/);
mal('Juan.Perez1', /igual al usuario/, 'juanperez1');
mal('x'.repeat(129) + '1', /demasiado larga/);
for (const bien of ['Sur-nueva-2026', 'caja12345', 'cuadre2026!', 'Mi abasto 77']) assert.equal(S.problemaClave(bien, 'admin'), null, bien);

console.log('  seguridad (unidad): IP detrás del proxy, límite, bloqueo de cuentas y política de claves OK');
