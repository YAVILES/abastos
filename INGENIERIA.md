# Abasto Cloud: notas para el equipo de ingeniería

Sistema de inventario, punto de venta, caja multimoneda, pedidos por app y reparto para minis abastos.
Este documento resume lo que hace falta para ponerlo en internet. La guía paso a paso de Fly.io está en
`DESPLIEGUE.md`; el detalle funcional, en `README.md`.

## Qué es

- Node 22 o superior con `node:sqlite`. La única dependencia es `@anthropic-ai/sdk` (solo para el reconocimiento por foto).
- Un solo proceso (`npm start`, puerto `PORT`, por defecto 3300) que sirve la API, el sistema administrativo y tres apps web:
  - `/` sistema administrativo (`/?e=<codigo>` fija la empresa)
  - `/tienda/<codigo>/` app de clientes (PWA)
  - `/reparto/<codigo>/` app de repartidores (PWA)
  - `/plataforma/` panel del operador (altas de abastos, licencias, pagos)
- Multiempresa: una base SQLite por empresa en `DATA_DIR/empresas/<codigo>.db` y una de la plataforma en `DATA_DIR/plataforma.db`.
- Respaldos diarios automáticos con `VACUUM INTO` en `RESPALDOS_DIR` (se conservan `RESPALDOS_CONSERVAR`, 14 por defecto).

## Stack técnico

| Capa | Tecnología |
|---|---|
| Lenguaje y ejecución | JavaScript (CommonJS) sobre Node.js 22 o superior. Sin TypeScript ni paso de compilación |
| Servidor | Sin framework: módulo `http` de Node y un enrutador propio (`routes.js`, unas 135 rutas) |
| Base de datos | SQLite con el módulo nativo `node:sqlite` (acceso síncrono). Sin ORM, SQL directo. Una base por empresa más una de la plataforma |
| Dependencias | Solo `@anthropic-ai/sdk` (reconocimiento por foto, opcional) |
| Frontend | JavaScript sin framework ni librerías, servido como archivos estáticos desde `public/`. Tres aplicaciones: administrativa (`/`), clientes (`/tienda/`) y repartidores (`/reparto/`). Las dos últimas tienen manifiesto de aplicación web instalable (PWA); no hay service worker, así que no funcionan sin conexión |
| Sesión y contraseñas | Token de sesión guardado en la base de cada empresa (formato `<codigo>.<hex>`); contraseñas con `scrypt` y sal |
| Contexto multiempresa | `AsyncLocalStorage`: cada petición abre la base de su empresa |
| Contenedor y despliegue | `Dockerfile` sobre `node:22-slim` y `fly.toml` para Fly.io (puerto interno 8080) |
| Pruebas | `npm test`: plan de conteos más 33 bloques de humo sobre una base temporal; `test/simulador.js` genera datos y audita la consistencia |

### Decisiones que conviene conocer

- SQLite con disco persistente en lugar de una base externa, para no depender de otro servicio. Pasar a PostgreSQL implica reescribir el acceso a datos, porque hoy es síncrono.
- Sin framework a propósito: pocas dependencias y poco que mantener. Migrar a Express o Fastify, o a React o Vue en el frontend, es posible pero es trabajo aparte.
- Todos los montos internos se guardan en USD; los bolívares y euros se convierten con la tasa del día.
- Roles y permisos editables por empresa (tabla `roles`): permisos por módulo (`mod.*`) y por acción. El administrador siempre tiene todo.

## Lo que necesita el servidor

1. **Disco persistente** montado en `DATA_DIR`. Sin él se pierden los datos en cada reinicio.
2. **Una sola instancia.** SQLite sincrónico: no escalar a varias réplicas ni usar discos compartidos.
3. **HTTPS con dominio propio.** Las apps de clientes y repartidores se instalan como PWA y las notificaciones
   necesitan HTTPS. Detrás de un proxy, definir `TRUST_PROXY=1`.
4. Dominio o subdominio apuntando al servicio, por ejemplo `abasto.<dominio>`.
5. Copia de los respaldos fuera del servidor (hoy solo quedan en el mismo disco).

## Variables de entorno

Ver `.env.example` (el servidor no lee archivos `.env`: las variables se definen en el entorno). Las claves van como secretos del proveedor, nunca en el repositorio.

| Variable | Para qué |
|---|---|
| `PORT` | Puerto HTTP (3300 por defecto) |
| `DATA_DIR` | Carpeta de datos (bases SQLite, accesos iniciales, respaldos) |
| `ADMIN_PASSWORD` | Clave del admin de la empresa `principal` que se crea sola. Si falta, se genera una y queda en `DATA_DIR/PRIMER_ACCESO.txt` |
| `PLATAFORMA_CLAVE` | Clave del operador del panel `/plataforma/`. Si falta, se genera en `DATA_DIR/PLATAFORMA_ACCESO.txt` |
| `EMPRESA_NOMBRE` | Nombre de la empresa `principal` |
| `TRUST_PROXY` | `1` si hay proxy o balanceador delante |
| `ANTHROPIC_API_KEY` | Activa el reconocimiento de productos por foto (opcional) |
| `RECONOCER_MODELO` | Modelo para el reconocimiento (opcional) |
| `RESPALDOS_DIR`, `RESPALDOS_CONSERVAR` | Dónde y cuántos respaldos guardar |

## Pruebas

```bash
npm test      # plan de conteos + 33 bloques de humo (API completa sobre una base temporal)
npm run demo  # carga la empresa demo con datos de ejemplo
```

## Pendiente o por validar en producción

- El reconocimiento por foto solo se probó contra un servicio simulado, no contra la API real.
- Notificaciones push al repartidor: la app está lista para usarlas, pero requieren HTTPS y no se han probado en un teléfono real.
- Lector de código de barras por cámara o puerto serial: no probado con hardware real.
- El cobro de licencias es manual (se registra el pago en el panel de la plataforma).
- No hay límite de intentos por IP más allá del de inicio de sesión; conviene poner un proxy con límites.
- El balance general es de la fecha actual y aún no registra activos fijos ni préstamos.

## Carga de inventario inicial desde Excel

- `xlsx.js` lee y escribe `.xlsx` sin dependencias (zip con `zlib`, `zlib.crc32` y XML a mano). Lee textos compartidos y en línea, números y booleanos; escribe estilos, anchos, panel congelado, filtro, celdas combinadas y listas desplegables. Se probó leyendo archivos hechos con `openpyxl` y abriendo los generados con `openpyxl`; no se ha abierto en Excel de escritorio.
- `inv_excel.js` define las columnas, arma la plantilla (hojas Instrucciones, Inventario, Columnas y Listas) y lee el libro lleno reconociendo los encabezados con o sin acentos, con o sin asterisco, y los nombres de la plantilla CSV anterior.
- Rutas (`routes.js`, permiso `productos.editar`): `GET /api/inventario/plantilla`, `POST /api/inventario/inicial/validar` (no escribe nada) y `POST /api/inventario/inicial/importar`. El archivo viaja en base64 dentro del JSON (tope del cuerpo: 4 MB).
- Reglas: sin ningún código la fila se reconoce por el nombre exacto (si es único) para no duplicar al volver a cargar; la existencia solo se carga en productos sin movimientos; los precios y costos de productos existentes exigen `precio.cambiar`; las filas con error no se cargan y la carga solo procede con ellas si se pide (`omitir_errores`). Las filas que empiezan con «(Ejemplo)» se ignoran.
- La interfaz está en `public/v_cat.js` (`asistenteInicial`) y la plantilla suelta se regenera con `node scripts/plantilla_inventario.js`.
- **Balanza y consulta de precios**: `docs/BALANZA_Y_CONSULTA_DE_PRECIOS.md`. Las etiquetas de peso variable (EAN-13 con prefijo 2) se leen en `balanza.js`: el PLU identifica el producto y el valor da el monto o el peso de esa pesada. La consulta de precios corre en la caja (F3) y como pantalla pública en `/precios/<empresa>/`.
- **Seguridad y respaldos**: `docs/AUDITORIA_SEGURIDAD.md` (hallazgos, qué se corrigió y qué queda) y `docs/SEGURIDAD_SERVIDOR.md` (Nginx, fail2ban, respaldo externo, restauración). Las copias se verifican al crearse y llevan manifiesto con SHA-256; `scripts/verificar_respaldos.js --restaurar-prueba` comprueba que se pueden restaurar y `scripts/restaurar_respaldo.js` las restaura. Un rol solo lee por la API lo que su permiso de módulo permite: al agregar una ruta nueva de lectura, ponle su permiso (`staff('GET', ruta, ['mod.x', 'permiso.y'], fn)`; una lista basta con tener uno).
- **Rehacer una carga mal hecha** (por ejemplo, productos duplicados): `scripts/reiniciar_carga_inicial.js <empresa>` borra los productos que solo tienen movimientos de la carga inicial (con sus movimientos y códigos de barras) y deja intactas ventas, compras, clientes y cajas. Corre en el servidor con el mismo `DATA_DIR` del sistema. Sin `--aplicar` es un simulacro; con `--aplicar` guarda antes una copia de la base y la lista de lo borrado en `DATA_DIR/respaldos/_manual/`. Si algún producto ya tiene ventas, compras, pedidos o conteos, se detiene y lo lista (`--omitir-con-actividad` lo deja y borra el resto). Otras opciones: `--desde`/`--hasta` (fecha de creación del producto), `--borrar-categorias-vacias`, `--si` (sin confirmación escrita). Después se sube el Excel corregido en Productos › Inventario inicial.
