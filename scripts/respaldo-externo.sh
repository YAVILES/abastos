#!/usr/bin/env bash
# Sincroniza los respaldos diarios locales hacia un almacenamiento externo usando rclone.
# Uso en cron (ej. todos los días a las 04:00, después del respaldo interno de las 03:37):
#   0 4 * * * RCLONE_DEST="b2:abastos-respaldos" bash /opt/abastos/scripts/respaldo-externo.sh >> /var/log/abasto-backup.log 2>&1
set -euo pipefail

RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ORIGEN="${RESPALDOS_DIR:-$RAIZ/data/respaldos}"
DESTINO="${RCLONE_DEST:-}"
RETENCION="${RETENCION_EXTERNA_DIAS:-14}"

[ -n "$DESTINO" ] || { echo "[backup] Define RCLONE_DEST (ej. b2:abastos-respaldos o r2:abastos-respaldos)" >&2; exit 1; }
command -v rclone >/dev/null 2>&1 || { echo "[backup] rclone no está instalado (apt install -y rclone)" >&2; exit 1; }
[ -d "$ORIGEN" ] || { echo "[backup] No existe la carpeta de respaldos: $ORIGEN" >&2; exit 1; }

echo "[backup] $(date -Is) Sincronizando $ORIGEN -> $DESTINO"
rclone copy "$ORIGEN" "$DESTINO" --transfers 2 --checkers 4
if [ "$RETENCION" -gt 0 ] 2>/dev/null; then
  echo "[backup] $(date -Is) Limpiando respaldos en $DESTINO con más de ${RETENCION} días"
  EXTRA_DEL=()
  if rclone config show "${DESTINO%%:*}" 2>/dev/null | grep -Eq '^[[:space:]]*type[[:space:]]*=[[:space:]]*mega'; then
    EXTRA_DEL+=(--mega-hard-delete)
  fi
  rclone delete "$DESTINO" --min-age "${RETENCION}d" "${EXTRA_DEL[@]}"
fi
echo "[backup] $(date -Is) OK"
