# Seguridad del servidor y de los respaldos · guía para los ingenieros

Complementa `docs/AUDITORIA_SEGURIDAD.md` y `DESPLIEGUE.md`. Reúne lo que el código de la aplicación no puede hacer solo: el proxy, el firewall, el bloqueo de IP, los respaldos fuera del servidor y qué hacer ante un incidente.
Las configuraciones de Nginx, fail2ban y systemd de abajo son ejemplos que **no se probaron en el servidor real**: valídenlas con `nginx -t`, `fail2ban-regex` y un reinicio controlado antes de dar el cambio por bueno.

## 1. Variables del `.env`

| Variable | Valor recomendado | Para qué |
|---|---|---|
| `TRUST_PROXY` | `1` | La app está detrás de Nginx: la IP del visitante sale de `X-Forwarded-For` |
| `TRUST_PROXY_HOPS` | `1` (o `2` con Cloudflare + Nginx) | Cuántos proxies hay delante. Se toma la IP que agregó el último de confianza |
| `HOST` | `127.0.0.1` | Con Nginx en el mismo servidor, la app solo debe escucharse desde allí. Si no, con `TRUST_PROXY=1` cualquiera que llegue al puerto directamente puede falsificar su IP |
| `HSTS` | `1` | Solo si no usa `TRUST_PROXY` y atiende HTTPS por otro camino. Con `TRUST_PROXY=1` ya se envía |
| `RESPALDO_CADA_HORAS` | `6` (o menos) | Cada cuánto se renueva la copia del día |
| `RESPALDOS_CONSERVAR` | `14` o más | Cuántos días de copias se guardan en el servidor |
| `RESPALDO_EXTERNO`, `RESPALDO_EXTERNO_MODO`, `RESPALDO_GPG_CLAVE_ARCHIVO` | ver sección 5 | Envío de copias fuera del servidor |

El archivo `.env` contiene claves: `chmod 600 /opt/abastos/.env` y que sea del mismo usuario que ejecuta el servicio. Con systemd, `HOST` y `TRUST_PROXY` van en ese archivo (lo lee `EnvironmentFile`); con Docker, `deploy.sh` ya publica el puerto solo en `127.0.0.1`.

## 2. Nginx

Límite de intentos en las rutas de ingreso, panel de la plataforma restringido y cabeceras. Ejemplo para `/etc/nginx/sites-available/abasto` (el `server` de HTTP lo completa `certbot`):

```nginx
# en el bloque http (por ejemplo /etc/nginx/conf.d/abasto-limites.conf)
limit_req_zone $binary_remote_addr zone=abasto_login:10m rate=10r/m;
server_tokens off;
```

```nginx
# /etc/nginx/snippets/abasto-proxy.conf
proxy_pass http://127.0.0.1:8080;          # mismo puerto que PORT en el .env
proxy_http_version 1.1;
proxy_set_header Host $host;
proxy_set_header X-Real-IP $remote_addr;
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;   # agrega la IP real AL FINAL; la app toma ese valor
proxy_set_header X-Forwarded-Proto $scheme;
```

```nginx
server {
    listen 443 ssl;
    server_name tuabasto.ejemplo.com.ve;
    # (certificado: lo agrega certbot)
    client_max_body_size 25m;

    # Ingreso: 10 intentos por minuto por IP, con una ráfaga corta (además del bloqueo por cuenta de la app)
    location = /api/login            { limit_req zone=abasto_login burst=5 nodelay; include snippets/abasto-proxy.conf; }
    location = /api/app/login        { limit_req zone=abasto_login burst=5 nodelay; include snippets/abasto-proxy.conf; }
    location = /api/app/registro     { limit_req zone=abasto_login burst=5 nodelay; include snippets/abasto-proxy.conf; }
    location = /api/plataforma/login { limit_req zone=abasto_login burst=3 nodelay; allow 203.0.113.10; deny all; include snippets/abasto-proxy.conf; }

    # Panel de la plataforma: crea empresas y restablece claves de administradores. Solo desde IP conocidas o por VPN.
    location /plataforma/     { allow 203.0.113.10; deny all; include snippets/abasto-proxy.conf; }
    location /api/plataforma/ { allow 203.0.113.10; deny all; include snippets/abasto-proxy.conf; }

    location / { include snippets/abasto-proxy.conf; }
}
```

Cambiar `203.0.113.10` por la IP fija de quienes administran la plataforma. Si no tienen IP fija, usar una VPN (WireGuard, Tailscale) y permitir solo la dirección de la VPN.
Las cabeceras de seguridad (CSP, HSTS, `X-Frame-Options`, etc.) las envía la propia aplicación; no hace falta repetirlas en Nginx.

## 3. fail2ban: bloquear a quien insiste

La aplicación escribe una línea por cada intento fallido, con la IP real:

```
AUTH_FAIL ip=203.0.113.50 area=staff cuenta=abasto-sur_admin motivo=clave_incorrecta
```

`/etc/fail2ban/filter.d/abasto.conf`:

```ini
[Definition]
failregex = AUTH_FAIL ip=<HOST> area=\S+ cuenta=\S+ motivo=(?:clave_incorrecta|pin_incorrecto|cuenta_bloqueada|bloqueada_por_fallos)
ignoreregex =
```

`/etc/fail2ban/jail.d/abasto.local` (servicio por systemd):

```ini
[abasto]
enabled    = true
backend    = systemd
journalmatch = _SYSTEMD_UNIT=abasto.service
filter     = abasto
port       = http,https
maxretry   = 10
findtime   = 10m
bantime    = 1h
```

Probar antes de activar: `fail2ban-regex "$(journalctl -u abasto.service -n 200 --no-pager)" /etc/fail2ban/filter.d/abasto.conf`. Si el servicio corre en Docker hay que enviar sus registros a journald (`--log-driver=journald`) o apuntar `logpath` al archivo de registros.

## 4. Firewall, SSH y servicio

```bash
ufw default deny incoming && ufw default allow outgoing
ufw allow OpenSSH && ufw allow 80 && ufw allow 443 && ufw enable      # el puerto de la app (8080) NO se abre
```

- **SSH:** solo con llave (`PasswordAuthentication no`), sin entrar como `root` directamente (`PermitRootLogin no`) y con un usuario de administración propio.
- **Actualizaciones:** `unattended-upgrades` para los parches de seguridad del sistema; Node 22 al día (la app exige 22.13 o más).
- **Usuario del servicio:** hoy corre como `root` con Node de `/root/.nvm`. Lo recomendable es un usuario sin privilegios (`abasto`) dueño solo de `/opt/abastos/data`. Eso exige mover Node a una ruta que ese usuario pueda leer; hacerlo con una ventana de mantenimiento. Con ese usuario, la unidad puede endurecerse:

```ini
[Service]
User=abasto
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ReadWritePaths=/opt/abastos/data
```

## 5. Respaldos

El sistema ya hace copias verificadas dentro del servidor (carpeta `DATA_DIR/respaldos/<empresa>/`, una por día, renovada cada 6 horas). Falta lo que protege de perder el servidor: **la copia externa** y **la vigilancia**.

### 5.1 Programación diaria

```cron
# crontab -e   (con el usuario que corre el servicio)
15 3 * * * cd /opt/abastos && set -a && . ./.env && set +a && /ruta/a/node --no-warnings scripts/verificar_respaldos.js >> /var/log/abasto-verificacion.log 2>&1
30 3 * * * cd /opt/abastos && set -a && . ./.env && set +a && bash scripts/respaldo_externo.sh >> /var/log/abasto-respaldo-externo.log 2>&1
# primer domingo de cada mes: además prueba que las copias se pueden restaurar
45 3 1-7 * 0 cd /opt/abastos && set -a && . ./.env && set +a && /ruta/a/node --no-warnings scripts/verificar_respaldos.js --restaurar-prueba >> /var/log/abasto-verificacion.log 2>&1
```

`verificar_respaldos.js` termina con código 0 (en orden), 1 (fallos) o 2 (advertencias). Conecten ese código de salida a un aviso: lo más simple es un servicio de monitoreo por «latido» (por ejemplo healthchecks.io o Uptime Kuma): el cron avisa solo cuando termina bien, y el servicio manda un mensaje si el aviso no llega. Sin esto, un respaldo que deja de funcionar pasa semanas sin que nadie lo note.

### 5.2 Copia externa

> Ya existe `scripts/respaldo-externo.sh` (con guion, de los ingenieros): sincroniza toda la carpeta de respaldos con `rclone` y limpia lo antiguo en el destino. `scripts/respaldo_externo.sh` (con guion bajo) hace otra cosa: primero corre la auditoría y **no envía nada si una copia está dañada**, manda solo la última copia de cada empresa con su manifiesto y puede cifrarla con GPG. Pueden usarse juntos (la auditoría antes, la sincronización después) o conservar solo uno; lo importante es que alguno corra todos los días.

Elegir un destino que no esté en el mismo servidor ni en la misma cuenta de hosting:

```bash
# Nube con rclone (Backblaze B2, Google Drive, S3...):  rclone config   ->  crea el remoto "respaldos"
RESPALDO_EXTERNO=respaldos:abasto-cloud            RESPALDO_EXTERNO_MODO=rclone
# Otro servidor por SSH:
RESPALDO_EXTERNO=copias@otro-servidor:/srv/abasto  RESPALDO_EXTERNO_MODO=rsync
# Disco o volumen montado:
RESPALDO_EXTERNO=/mnt/respaldos                    RESPALDO_EXTERNO_MODO=local
# Cifrado antes de salir (recomendado si el destino no es propio): archivo con una frase larga, permiso 600, guardada TAMBIÉN fuera del servidor
RESPALDO_GPG_CLAVE_ARCHIVO=/opt/abastos/.frase-respaldos
```

Las copias contienen datos de clientes y claves cifradas. Si el destino es de un tercero, cifren siempre. **Sin la frase no se puede recuperar nada**: guárdenla en un gestor de claves aparte.
El script no envía nada si la verificación encuentra fallos, y con `rclone` usa `--immutable` (no sobrescribe copias ya enviadas). Para descifrar: `gpg --batch --passphrase-file <frase> -o 2026-11-29.db -d 2026-11-29.db.gpg`.
Para historial largo, configuren en el destino una regla de retención (por ejemplo, conservar una copia mensual durante un año).

### 5.3 Restaurar

Con el servicio detenido y el nombre de la empresa:

```bash
systemctl stop abasto
node --no-warnings scripts/restaurar_respaldo.js <empresa> 2026-11-29                              # simulacro: verifica y muestra qué hará
node --no-warnings scripts/restaurar_respaldo.js <empresa> 2026-11-29 --aplicar --servicio-detenido
systemctl start abasto
```

Antes de reemplazar, el script guarda la base actual en `DATA_DIR/respaldos/_manual/`. Todo lo hecho después de esa copia se pierde (con la renovación cada 6 horas, como máximo 6 horas de movimientos). Cuando se pierde el servidor completo, se instala el sistema, se trae la copia externa, se descifra y se restaura con `scripts/restaurar_respaldo.js <empresa> /ruta/a/copia.db`; el panel de la plataforma debe tener también su copia (`_plataforma`).
Anoten cuánto tarda en el primer ensayo real: ese es el tiempo de recuperación que se le promete a los clientes.

## 6. Lista de comprobación de puesta en producción

- [ ] `TRUST_PROXY=1`, `HOST=127.0.0.1`, y el puerto de la app cerrado en el firewall (`ss -ltnp` solo muestra 80, 443 y SSH hacia fuera)
- [ ] HTTPS con certificado vigente y renovación automática de `certbot` (`certbot renew --dry-run`)
- [ ] `/plataforma/` y `/api/plataforma/` limitados por IP o VPN (probar desde otra red: debe dar 403)
- [ ] Límite de intentos de Nginx activo (probar 20 ingresos seguidos desde una IP: deben aparecer 503 o 429)
- [ ] fail2ban activo con el filtro de la app (`fail2ban-client status abasto`)
- [ ] `.env` con permiso 600; `PLATAFORMA_ACCESO.txt` y `PRIMER_ACCESO.txt` borrados tras guardar sus claves
- [ ] Clave del operador de plataforma larga y única, guardada en un gestor de claves
- [ ] Las empresas nuevas se crean sin dejar claves en mensajes; si hay que enviarlas, es una clave temporal (la app obliga a cambiarla al primer ingreso)
- [ ] SSH solo con llave, sin `root` directo; actualizaciones automáticas de seguridad
- [ ] Cron de verificación diaria y de copia externa instalados, con aviso si fallan
- [ ] Una restauración completa de ensayo hecha desde la copia externa, con el tiempo anotado
- [ ] `GET /api/plataforma/respaldos` (con sesión de operador) muestra todas las empresas con copia de hoy y verificada

## 7. Si se sospecha una intrusión

1. **Contener:** cerrar todas las sesiones de la empresa afectada: `DELETE FROM sesiones;` en su base (con el servicio detenido), o restablecer la clave del administrador desde el panel (eso cierra sus sesiones). Si es la plataforma, cambiar la clave del operador y borrar `sesiones` de `plataforma.db`.
2. **Entender:** revisar la auditoría de la empresa (Reportes › Auditoría: `login`, `login_fallido`, `cuenta_bloqueada`, `respaldo_descargado`, `cambio_clave`, usuarios creados y roles editados) y los registros del servicio (`journalctl -u abasto | grep AUTH_FAIL`) y de Nginx.
3. **Preservar:** guardar una copia de la base y de los registros antes de cambiar nada más.
4. **Recuperar:** si hubo alteración de datos, restaurar desde la última copia anterior al incidente (sección 5.3). Cambiar las claves de todos los usuarios de esa empresa.
5. **Avisar:** informar al cliente qué pasó, qué datos pudieron verse y qué se hizo.
