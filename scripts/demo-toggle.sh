#!/usr/bin/env bash
# Enciende o apaga los consumidores de eventos en AWS.
#
# El long-polling de SQS es el mayor costo del sistema (~USD 0.80/mes) y se paga por
# estar encendido, no por el tráfico: 4 colas × ~648.000 ReceiveMessage/mes aunque no
# llegue un solo mensaje. Apagarlos entre demos deja la factura en centavos.
#
# La API pública sigue respondiendo en ambos modos: solo se pausa el consumo de eventos,
# así que los pedidos se aceptan pero no se preparan hasta encenderlos.
set -euo pipefail
cd "$(dirname "$0")/.."

MODE="${1:-}"
[ "$MODE" = "on" ] || [ "$MODE" = "off" ] || { echo "Uso: $0 on|off" >&2; exit 1; }

ENABLED=$([ "$MODE" = "on" ] && echo true || echo false)
ALERT_EMAIL="${ALERT_EMAIL:?Falta ALERT_EMAIL}"

# Mismo criterio que deploy.sh: en cuentas con el tope por defecto (10) no se puede
# reservar concurrencia, y omitirlo aquí haría fallar el toggle con UPDATE_ROLLBACK.
LIMIT="$(aws lambda get-account-settings --query 'AccountLimit.ConcurrentExecutions' --output text 2>/dev/null || echo 0)"
if [ "$LIMIT" -lt 75 ] 2>/dev/null; then RESERVE=false; else RESERVE=true; fi

echo "▸ Consumidores -> ${MODE} (concurrencia de la cuenta: ${LIMIT}, reservar: ${RESERVE})"
(cd infra && npx cdk deploy free-lunch-services --require-approval never \
   -c alertEmail="$ALERT_EMAIL" \
   -c eventSourcesEnabled="$ENABLED" \
   -c geminiApiKeyParameter="${GEMINI_PARAM:-/free-lunch/gemini/api-key}" \
   -c reserveConcurrency="$RESERVE")

if [ "$MODE" = "on" ]; then
  echo "✔ Encendidos. Recuerda 'pnpm demo:off' al terminar: se paga por estar encendido."
else
  echo "✔ Apagados. La API sigue respondiendo; los pedidos no se preparan."
fi
