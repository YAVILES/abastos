# Auditoría de seguridad y de respaldos · Abasto Cloud

Fecha: 29 de noviembre de 2026 · Alcance: el código de la aplicación (`server.js`, `routes.js`, `plataforma*.js`, `db.js`, `respaldo.js`, la interfaz en `public/`) y los scripts de despliegue.
Método: lectura del código, pruebas automáticas, pruebas en un navegador real y una restauración de prueba con datos de ejemplo.

> Lo que **no** cubre: el servidor real de producción (Nginx, firewall, SSH, sistema operativo, permisos del disco), una prueba de penetración externa ni la revisión de ningún cliente en particular.
> Para eso está la lista de comprobación de `docs/SEGURIDAD_SERVIDOR.md`, que deben pasar los ingenieros.

## Resumen

| | Hallazgos | Corregidos en el código | Quedan por hacer (servidor o decisión) |
|---|---|---|---|
| Seguridad contra intrusos | 12 | 11 | 1, más 7 recomendaciones |
| Respaldos | 8 | 4 | 4 (dos con herramienta lista que falta configurar y dos recomendaciones) |

Los tres hallazgos más graves eran estos:

1. **Se podía adivinar una clave sin límite de intentos** falsificando una cabecera (S-01).
2. **Un cliente podía robar la sesión del administrador** con un comprobante de pago manipulado (S-02).
3. **El respaldo del día se hacía una sola vez**, al arrancar el servicio, y solo se vigilaba que existiera, no que sirviera (B-01 y B-02). En la prueba, la copia tenía 0 ventas cuando el sistema ya tenía 32.

Estado de las pruebas: `npm test` pasa 42 bloques, entre ellos los nuevos de seguridad (`test/seguridad_unit.js` y el bloque «seguridad» de `test/smoke.js`).

---

## A. Seguridad contra hackeo e intrusos

| ID | Gravedad | Hallazgo | Estado |
|---|---|---|---|
| S-01 | Alta | El límite de intentos de ingreso se saltaba escribiendo `X-Forwarded-For`. | Corregido |
| S-02 | Alta | Comprobante de pago manipulado ejecutaba código en el navegador del personal (XSS almacenado). | Corregido |
| S-03 | Alta | Cualquier usuario con sesión leía por la API cuentas, deudas, compras, ventas e inventario. | Corregido (queda un residual, ver abajo) |
| S-04 | Media | Sin bloqueo de cuentas ni registro de intentos fallidos. | Corregido |
| S-05 | Media | Claves de 6 caracteres y claves iniciales conocidas (por ejemplo `Admin.123`, enviada por mensaje). | Corregido |
| S-06 | Media | Al cambiar la clave, las demás sesiones seguían abiertas. | Corregido |
| S-07 | Media | Sin política de seguridad de contenido (CSP), `Permissions-Policy` ni HSTS. | Corregido |
| S-08 | Media | La copia completa de la base la descargaba cualquier supervisor y traía las sesiones abiertas. | Corregido |
| S-09 | Baja | Recorrido de carpetas por prefijo y URL mal codificada que daba error 500. | Corregido |
| S-10 | Baja | Sin tiempos límite de conexión (ataques lentos) y memoria sin purga en el control de intentos. | Corregido |
| S-11 | Baja | Archivos con claves en texto claro y bases con permisos por defecto. | Corregido (en Linux) |
| S-12 | Info | Con `TRUST_PROXY=1` la app escuchaba en todas las interfaces: si el puerto es alcanzable desde internet, la IP se puede falsificar. | Aviso al arrancar y variable `HOST`; falta aplicarlo en el servidor |

### S-01 · Límite de intentos evadible (alta)

`ipDe()` tomaba el **primer** valor de `X-Forwarded-For`. Ese valor lo escribe el visitante: Nginx, con la configuración del despliegue (`$proxy_add_x_forwarded_for`), agrega la IP real **al final**. Quien cambiara la cabecera en cada petición parecía una IP nueva y nunca llegaba al límite de 6 intentos por minuto. Así se podían probar claves de personal, PIN de clientes (4 a 8 dígitos) y la clave del panel de la plataforma sin freno.

Corrección: con `TRUST_PROXY=1` se usa la IP que agregó el proxy (el último valor; `TRUST_PROXY_HOPS=2` si hay dos proxies encadenados). Además, **cada cuenta se bloquea 15 minutos tras 5 intentos fallidos, sin importar desde qué IP vengan**, de modo que aunque se falsifique la IP no se puede adivinar una clave. Prueba: `test/seguridad_unit.js` y el bloque «seguridad» de `test/smoke.js` (5 fallos desde IP distintas y el sexto intento, con la clave correcta, recibe 429).

### S-02 · XSS almacenado por el comprobante de pago (alta)

El servidor aceptaba como comprobante cualquier texto que empezara por `data:image/`, y la pantalla de pedidos lo insertaba como `<img src="${comprobante}">`. Un cliente (el registro de clientes es público) podía enviar `data:image/x" onerror="…` y, cuando el personal abría «Ver comprobante», se ejecutaba su código con la sesión del empleado. El token de sesión está en `localStorage`, así que se podía robar y entrar como administrador.

Corrección en tres capas: el servidor solo acepta una imagen PNG, JPG o WEBP en base64 real; la pantalla crea la imagen con el DOM (`A.verImagen`) y no como texto HTML; y la CSP (S-07) impide ejecutar código que no sea de la aplicación. Prueba: tres comprobantes con código se rechazan y uno con imagen real se acepta.

### S-03 · Control de acceso roto en la API (alta)

La interfaz ocultaba módulos según el rol, pero unas 20 rutas de lectura de la API no pedían ningún permiso. Un vendedor o un almacenista, con solo iniciar sesión, podía pedir `/api/cuentas` (saldos de bancos), `/api/cxp` (lo que se debe a proveedores), `/api/compras`, `/api/ventas`, `/api/inventario` (con costos) y `/api/cashea`.

Corrección: esas rutas piden ahora el permiso del módulo correspondiente (`mod.cuentas`, `mod.cxp`, `mod.compras`, etc.) o los permisos operativos que de verdad lo necesitan (por ejemplo, el cajero ve las cuentas porque cobra). Prueba: el vendedor recibe 403 en nueve rutas sensibles y conserva las suyas; el cajero ve cuentas y ventas pero no deudas ni compras.

**Residual, no cambiado:** `/api/productos` devuelve el costo y el margen a cualquier rol con sesión (el punto de venta usa esa lista), y la pantalla de Inicio muestra totales de ventas, utilidad y inventario valorizado a todos los roles. Para ocultarlos hay que separar la lista pública de productos de la de gestión; es un cambio de interfaz que conviene decidir con calma.

### S-04 · Bloqueo de cuentas y registro de intentos (media)

No había bloqueo de cuentas ni rastro de los intentos fallidos. Ahora: 5 fallos en 15 minutos bloquean la cuenta durante 15 minutos (personal, clientes de la app y operador de la plataforma). Cada fallo deja una línea `AUTH_FAIL ip=… area=… cuenta=… motivo=…` en el registro del servicio, que fail2ban puede leer, y, cuando el usuario existe, una fila `login_fallido` o `cuenta_bloqueada` en la auditoría de la empresa. Los intentos contra usuarios inexistentes no se guardan en la base, para que un atacante no pueda llenarla.

Compromiso: el bloqueo por cuenta permite que alguien bloquee a propósito a un empleado durante 15 minutos escribiendo mal su clave. Es la contrapartida habitual de este control; se limita a 15 minutos y queda registrado.

### S-05 · Claves débiles e iniciales conocidas (media)

Mínimo de 6 caracteres sin más reglas. El mensaje de acceso de una empresa nueva llevaba la clave `Admin.123` en texto claro. Ahora: mínimo 8 caracteres, al menos dos tipos (minúsculas, mayúsculas, números o símbolos), no puede ser una clave común ni igual al usuario. **El administrador de una empresa nueva, o cuya clave restablece la plataforma, debe cambiarla al primer ingreso**: hasta entonces la API solo le permite cambiar la clave o salir.

### S-06 · Sesiones tras cambiar la clave (media)

Cambiar la clave no cerraba las demás sesiones: quien ya hubiera robado una sesión la conservaba. Ahora se cierran todas las demás sesiones de esa persona. (Restablecer la clave desde el panel de usuarios ya las cerraba.)

### S-07 · Cabeceras de seguridad (media)

Se agregaron: `Content-Security-Policy` (solo código de la propia aplicación, sin `object`, sin `base`, con `frame-ancestors 'self'`), `Permissions-Policy` (cámara solo para la aplicación; micrófono, ubicación y pagos apagados) y `Strict-Transport-Security` (cuando hay proxy HTTPS). Para poder aplicar la CSP se movió el único script dentro del HTML y un `onclick` a archivos propios.

Verificación hecha en un Chrome real: se recorrieron 24 pantallas del sistema, el cobro, el ticket, el generador de QR, la vista previa de la app de clientes, la tienda, la app de reparto y el panel de la plataforma, sin un solo bloqueo ni error de JavaScript. Como control, un script y un `onerror` inyectados a propósito **sí** quedaron bloqueados (3 avisos).

### S-08 · Descarga de la base (media)

`/api/respaldo` entregaba la base completa (claves cifradas de todos los usuarios y datos de clientes) a cualquiera con permiso de parámetros, que incluye a los supervisores, y con las sesiones abiertas dentro del archivo. Ahora solo la baja quien administra usuarios, queda en la auditoría y sale sin sesiones.

### S-09 a S-12 (baja e informativas)

- **S-09:** la comprobación de carpeta usaba `startsWith` sin separador (una carpeta hermana con el mismo prefijo habría pasado); ahora es exacta. Una URL mal codificada daba error 500; ahora 400.
- **S-10:** `headersTimeout` de 20 s, `requestTimeout` de 120 s y `keepAliveTimeout` de 5 s. El mapa de intentos se purga cada minuto, para que un ataque con millones de IP no llene la memoria.
- **S-11:** `PRIMER_ACCESO.txt` y `PLATAFORMA_ACCESO.txt` se crean con permiso 600 y piden borrarse; las carpetas de datos quedan en 700 y las bases en 600 (en Linux).
- **S-12:** si `TRUST_PROXY=1` y la app escucha en `0.0.0.0`, el servicio avisa al arrancar. Con Nginx en el mismo servidor debe usarse `HOST=127.0.0.1`.

### Lo que se revisó y salió bien

- **Inyección SQL:** todas las consultas usan parámetros. Las interpolaciones que hay en el SQL son fragmentos fijos del código (listas de condiciones con `?`, nombres de tablas propios) y ninguna recibe texto del usuario.
- **Dependencias:** `npm audit --omit=dev` no encuentra vulnerabilidades (la única dependencia es el SDK de Anthropic).
- **Claves:** guardadas con scrypt y sal propia, comparadas en tiempo constante. Los tokens son de 192 bits aleatorios.
- **Aislamiento entre empresas:** una base SQLite por empresa; el token de una no abre otra (hay prueba).
- **CORS:** la API no abre ningún origen distinto al propio.
- **Escape en la interfaz:** los datos que vienen del servidor pasan por `e()` antes de ir a `innerHTML`; el hallazgo S-02 era la excepción.

### Recomendaciones que no se implementaron

| Recomendación | Por qué queda pendiente |
|---|---|
| Restringir `/plataforma/` por IP o por VPN en Nginx | Es del servidor. Ese panel crea empresas y restablece claves de administradores: no debería estar abierto a internet |
| Segundo factor de autenticación (2FA) para administradores y operador de plataforma | Es una funcionalidad nueva |
| Guardar la sesión en una cookie `HttpOnly` en vez de `localStorage` | Cambio mayor en toda la interfaz. La CSP reduce mucho el riesgo mientras tanto |
| Ejecutar el contenedor sin ser `root` | Cambiar el usuario del Dockerfile puede dejar sin permiso de escritura al volumen existente; hay que hacerlo con el volumen a la vista |
| Separar costos y totales financieros de las vistas de los roles bajos | Ver S-03, residual |
| Límite diario de registros de clientes y CAPTCHA | Hoy el límite es de 6 intentos por minuto y por IP |
| Alertas automáticas cuando falla un respaldo o suben los intentos fallidos | Requiere un sistema de monitoreo (ver `docs/SEGURIDAD_SERVIDOR.md`) |

---

## B. Respaldos de la información de los clientes

| ID | Gravedad | Hallazgo | Estado |
|---|---|---|---|
| B-01 | Alta | Solo una copia al día, hecha al arrancar el servicio: se podía perder todo lo vendido después. | Corregido |
| B-02 | Alta | Ninguna copia se verificaba: una dañada o vacía contaba como buena. | Corregido |
| B-03 | Alta | Las copias estaban en el mismo disco que la base: si el disco falla, se pierde todo. | Herramienta lista; falta configurar el destino |
| B-04 | Media | No había herramienta ni procedimiento para restaurar. | Corregido |
| B-05 | Media | Las copias llevaban dentro las sesiones abiertas. | Corregido |
| B-06 | Media | Nadie se entera si un respaldo falla (solo una línea en el registro). | Parcial: estado en el panel y script con código de salida; falta conectarlo a una alerta |
| B-07 | Baja | Solo se guardan 14 copias diarias, sin copias mensuales de largo plazo. | Recomendación |
| B-08 | Info | Las copias locales no están cifradas. | Permisos 600/700; cifrado GPG opcional en el envío externo |

### B-01 · Una copia al día (alta)

El respaldo diario se creaba la primera vez que corría el ciclo y, como ya existía, no se renovaba en todo el día. Con el sistema reiniciándose pocas veces, la «copia de hoy» podía ser de la madrugada. La auditoría lo comprobó en la práctica: la copia traía 0 ventas y la base viva tenía 32.

Corrección: la copia del día se renueva cuando tiene más de 6 horas (`RESPALDO_CADA_HORAS`, por defecto 6) y se reemplaza solo después de verificar la nueva. **Objetivo de pérdida máxima de datos: 6 horas** en el servidor, y de unas 24 horas si se pierde el servidor entero y solo existe la copia externa diaria.

### B-02 · Copias sin verificar (alta)

Antes de dar por buena una copia, ahora se abre en modo de solo lectura y se comprueba:

1. integridad de SQLite (`integrity_check`);
2. sin referencias rotas entre tablas (`foreign_key_check`);
3. que existan las tablas básicas (`usuarios` y `productos`, o `empresas` y `operadores` en la plataforma);
4. el conteo de filas de 12 tablas clave.

Si falla, la copia se descarta y queda el error en el registro. Si pasa, se guarda un manifiesto `.json` con su huella SHA-256, su tamaño y los conteos. Un script permite comprobar después que nadie la alteró.

### B-03 · Copias en el mismo disco (alta)

`scripts/respaldo_externo.sh` envía la última copia verificada de cada empresa fuera del servidor, con `rclone` (nube), `rsync` por SSH o a una carpeta local (disco montado), con cifrado GPG opcional. Antes de enviar corre la auditoría y **no sale nada si encuentra fallos**. Se probó solo en el modo de carpeta local: los modos `rclone` y `rsync` y el cifrado GPG dependen del destino real y deben probarlos los ingenieros.

### B-04 · Restauración (media)

`scripts/restaurar_respaldo.js` restaura una empresa desde la copia de un día o desde un archivo. Verifica la copia, **guarda la base actual** antes de reemplazarla (para poder deshacer), reemplaza de forma atómica, elimina los archivos `-wal` y `-shm` de la base anterior, comprueba que la restaurada abre bien y exige confirmar que el servicio está detenido. Probado con datos de ejemplo: el simulacro, el rechazo sin confirmación, el rechazo de una copia truncada y la restauración real.

### Auditoría de respaldos y restauración de prueba

`scripts/verificar_respaldos.js` revisa, por empresa y para la plataforma: que haya copia, que tenga menos de 26 horas, que la huella coincida con el manifiesto, que la integridad sea correcta y que no tenga muchas menos filas que la base viva. Con `--restaurar-prueba` además **restaura cada copia en una carpeta temporal y abre la base con el código real de la aplicación**: es la única prueba de que una copia sirve. Termina con código 0 (en orden), 1 (fallos) o 2 (advertencias), para usarlo desde un cron o un monitor. Debe correrse cada día; la restauración de prueba, al menos una vez al mes.

El panel de la plataforma expone el mismo estado en `GET /api/plataforma/respaldos` y permite forzar un ciclo con `POST /api/plataforma/respaldos/ahora`.

### Lo que sigue pendiente en respaldos

- Elegir el destino externo (nube o servidor propio), configurarlo y probar el envío y una restauración desde esa copia.
- Programar en el servidor, todos los días, el respaldo externo y la auditoría, y recibir un aviso cuando alguno falle.
- Decidir cuánto historial largo se conserva (por ejemplo, una copia mensual durante un año) en el destino externo.
- Hacer, con el primer cliente real, una restauración completa de ensayo y anotar cuánto tarda.

---

## Qué cambia para quienes usan el sistema

- Una empresa nueva obliga a su administrador a cambiar la clave inicial al primer ingreso.
- Las claves nuevas deben tener 8 caracteres o más y combinar dos tipos de carácter.
- Cinco claves o PIN equivocados bloquean la cuenta 15 minutos.
- Los supervisores ya no pueden descargar la copia de la base; solo el administrador.
- Los roles sin acceso a un módulo ya no pueden leer sus datos ni llamando directamente a la API.
- Cambiar la clave cierra las demás sesiones abiertas de esa persona.

## Archivos de este trabajo

`seguridad.js` (IP real, bloqueo, claves) · `respaldo.js` (verificación, manifiesto, renovación) · `scripts/verificar_respaldos.js` · `scripts/restaurar_respaldo.js` · `scripts/respaldo_externo.sh` · `test/seguridad_unit.js` · bloque «seguridad» de `test/smoke.js` · `docs/SEGURIDAD_SERVIDOR.md`.
