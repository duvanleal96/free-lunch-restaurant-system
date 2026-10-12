#!/usr/bin/env bash
# Levanta TODO el sistema en local: backend, infraestructura simulada y tablero.
#
# Un solo comando porque el entorno tiene dos partes que deben arrancar en orden:
# los contenedores (que tardan en estar sanos) y el servidor de desarrollo del
# tablero, que necesita saber a qué API apuntar.
set -euo pipefail

cd "$(dirname "$0")/.."

GATEWAY_PORT="${GATEWAY_PORT:-4000}"
WEB_PORT="${WEB_PORT:-3000}"
API_URL="http://localhost:${GATEWAY_PORT}"

echo "▸ Levantando contenedores…"
docker compose up -d --build

echo "▸ Esperando a que la API responda…"
for i in $(seq 1 60); do
  if curl -sf --max-time 3 "${API_URL}/health" >/dev/null 2>&1; then
    echo "  ✔ API lista en ${API_URL}"
    break
  fi
  [ "$i" -eq 60 ] && { echo "  ✗ La API no respondió. Revisa: docker compose logs"; exit 1; }
  sleep 2
done

# La caché de Next se corrompe cuando se recompilan los paquetes compartidos, que el
# tablero importa desde el código fuente. Limpiarla aquí evita el error
# "__webpack_modules__[moduleId] is not a function".
if [ -d web/.next ]; then
  echo "▸ Limpiando caché del tablero…"
  find web/.next -mindepth 1 -delete 2>/dev/null || true
  rmdir web/.next 2>/dev/null || true
fi

echo "▸ Arrancando el tablero en http://localhost:${WEB_PORT}"
echo
echo "   API      ${API_URL}"
echo "   Tablero  http://localhost:${WEB_PORT}"
echo "   Ctrl+C detiene el tablero; los contenedores siguen vivos."
echo "   Para pararlo todo:  docker compose down"
echo

# Las variables van en línea a propósito: `web/.env.local` puede tener
# NEXT_PUBLIC_USE_MOCK=true, que forzaría el modo demostración aunque la API esté viva.
cd web
NEXT_PUBLIC_API_URL="${API_URL}" NEXT_PUBLIC_USE_MOCK=false exec npx next dev -p "${WEB_PORT}"
