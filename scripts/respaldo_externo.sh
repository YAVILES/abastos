#!/usr/bin/env bash
# Envía las últimas copias de respaldo VERIFICADAS a un lugar fuera del servidor.
#
# Los respaldos automáticos viven en el mismo disco que la base: si el disco falla, el servidor se pierde o alguien lo borra,
# se van los dos. Esta copia externa es lo que permite recuperarse de eso.
#
# Variables (en /opt/abastos/.env o en el entorno del cron):
#   RESPALDO_EXTERNO          destino. Según el modo: "remoto:carpeta" (rclone), "usuario@host:/ruta" (rsync por SSH) o una carpeta local (por ejemplo un disco montado)
#   RESPALDO_EXTERNO_MODO     rclone (por defecto) | rsync | local
#   RESPALDO_GPG_CLAVE_ARCHIVO  (opcional) archivo con la frase para cifrar cada copia con GPG (AES256) antes de enviarla. Recomendado si el destino no es tuyo
#   DATA_DIR / RESPALDOS_DIR  igual que en la aplicación
#   ABASTO_NODE               Node >= 22.13 (por defecto "node")
#
# Programarlo todos los días después del respaldo, por ejemplo (crontab -e):
#   30 3 * * * cd /opt/abastos && set -a && . ./.env && set +a && bash scripts/respaldo_externo.sh >> /var/log/abasto-respaldo-externo.log 2>&1
set -euo pipefail

RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$RAIZ"
DATOS="${DATA_DIR:-$RAIZ/data}"
ORIGEN="${RESPALDOS_DIR:-$DATOS/respaldos}"
DESTINO="${RESPALDO_EXTERNO:-}"
MODO="${RESPALDO_EXTERNO_MODO:-rclone}"
NODE="${ABASTO_NODE:-node}"
[ -n "$DESTINO" ] || { echo "[respaldo-externo] Falta RESPALDO_EXTERNO (el destino)" >&2; exit 1; }
[ -d "$ORIGEN" ] || { echo "[respaldo-externo] No existe $ORIGEN" >&2; exit 1; }

# 1) No se envía nada si la auditoría de respaldos encuentra fallos: no tiene sentido sacar una copia dañada del servidor
echo "[respaldo-externo] $(date -Is) verificando respaldos locales"
set +e
DATA_DIR="$DATOS" RESPALDOS_DIR="$ORIGEN" "$NODE" --no-warnings "$RAIZ/scripts/verificar_respaldos.js"
estado=$?
set -e
if [ "$estado" -eq 1 ]; then echo "[respaldo-externo] La verificación falló: no se envía nada" >&2; exit 1; fi

# 2) Se prepara una carpeta temporal con la última copia de cada empresa (y su manifiesto)
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
umask 077
for dir in "$ORIGEN"/*/; do
  nombre="$(basename "$dir")"
  [ "$nombre" = "_manual" ] && continue
  ultima="$(ls -1 "$dir" 2>/dev/null | grep -E '^[0-9]{4}-[0-9]{2}-[0-9]{2}\.db$' | sort | tail -1 || true)"
  [ -n "$ultima" ] || continue
  mkdir -p "$TMP/$nombre"
  base="${ultima%.db}"
  if [ -n "${RESPALDO_GPG_CLAVE_ARCHIVO:-}" ]; then
    gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-file "$RESPALDO_GPG_CLAVE_ARCHIVO" --symmetric --cipher-algo AES256 -o "$TMP/$nombre/$base.db.gpg" "$dir/$ultima"
  else
    cp "$dir/$ultima" "$TMP/$nombre/$base.db"
  fi
  [ -f "$dir/$base.json" ] && cp "$dir/$base.json" "$TMP/$nombre/$base.json"
  echo "[respaldo-externo]   $nombre: $base"
done

# 3) Envío
case "$MODO" in
  rclone) rclone copy "$TMP" "$DESTINO" --immutable --no-traverse ;;
  rsync)  rsync -a --chmod=D700,F600 "$TMP"/ "$DESTINO"/ ;;
  local)  mkdir -p "$DESTINO"; cp -r "$TMP"/. "$DESTINO"/ ;;
  *) echo "[respaldo-externo] Modo desconocido: $MODO" >&2; exit 1 ;;
esac
echo "[respaldo-externo] $(date -Is) enviado a $DESTINO ($MODO)${RESPALDO_GPG_CLAVE_ARCHIVO:+, cifrado con GPG}"
[ "$estado" -eq 2 ] && echo "[respaldo-externo] OJO: la verificación local tuvo advertencias (revisa el informe de arriba)"
exit 0
