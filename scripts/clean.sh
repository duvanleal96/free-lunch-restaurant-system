#!/usr/bin/env bash
# Limpia cachés de build. Útil cuando Next falla con
# "__webpack_modules__[moduleId] is not a function", que ocurre al recompilar los
# paquetes compartidos mientras el servidor de desarrollo está vivo: el manifiesto
# de Next queda apuntando a módulos que ya no existen.
set -euo pipefail
cd "$(dirname "$0")/.."

echo "▸ Deteniendo el servidor del tablero…"
pkill -f "next dev" 2>/dev/null || true
pkill -f "next-server" 2>/dev/null || true
sleep 2

wipe() {
  [ -e "$1" ] || return 0
  find "$1" -mindepth 1 -delete 2>/dev/null || true
  rmdir "$1" 2>/dev/null || true
  echo "  ✔ $1"
}

echo "▸ Limpiando cachés…"
wipe web/.next
wipe web/node_modules/.cache
for d in packages/*/dist services/*/dist services/*/build infra/cdk.out; do wipe "$d"; done
find . -name '*.tsbuildinfo' -not -path './node_modules/*' -delete 2>/dev/null || true

echo
echo "Listo. Arranca de nuevo con:  pnpm dev"
