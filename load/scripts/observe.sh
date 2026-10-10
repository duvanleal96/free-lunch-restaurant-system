#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# Observador del LADO DEL SISTEMA: muestrea la profundidad de las 4 colas FIFO y
# de sus 4 DLQ cada INTERVAL segundos y la escribe en un CSV.
#
#   observe.sh <salida.csv>
#
# Variables: TARGET=local|aws (defecto local) · INTERVAL (defecto 5 local / 15 aws)
#            AWS_ENDPOINT (local: http://localhost:4566)
#
# Cada muestra son 8 llamadas GetQueueAttributes. Con INTERVAL=15 durante 2 h
# (soak) son ~3,8 k req SQS: se cuentan en el presupuesto (doc §6). No bajes
# INTERVAL en AWS.
#
# Lectura de la salida:
#   visible  > 0 sostenido en una cola  -> el consumidor no da abasto (cuello de botella)
#   inflight > 0 con visible 0          -> trabajo en curso / mensajes esperando backoff
#   cualquier DLQ visible > 0           -> MENSAJE PERDIDO para el flujo normal (alarma)
# ---------------------------------------------------------------------------
set -uo pipefail

OUT="${1:?uso: observe.sh <salida.csv>}"
TARGET="${TARGET:-local}"
PREFIX="free-lunch"
QUEUES=(dish-lifecycle ingredient-reservation ingredient-purchase order-progress)

if [[ "$TARGET" == "local" ]]; then
  AWS_ENDPOINT="${AWS_ENDPOINT:-http://localhost:4566}"
  export AWS_ACCESS_KEY_ID="${AWS_ACCESS_KEY_ID:-test}" AWS_SECRET_ACCESS_KEY="${AWS_SECRET_ACCESS_KEY:-test}"
  export AWS_DEFAULT_REGION="${AWS_DEFAULT_REGION:-us-east-1}"
  INTERVAL="${INTERVAL:-5}"
else
  AWS_ENDPOINT=""
  INTERVAL="${INTERVAL:-15}"
fi

awsx() { aws ${AWS_ENDPOINT:+--endpoint-url "$AWS_ENDPOINT"} "$@"; }

qurl() { # $1 = nombre de cola
  if [[ -n "$AWS_ENDPOINT" ]]; then
    echo "${AWS_ENDPOINT}/000000000000/$1"   # path-style: no depende de DNS *.localstack.cloud
  else
    awsx sqs get-queue-url --queue-name "$1" --query QueueUrl --output text
  fi
}

declare -a NAMES URLS
for q in "${QUEUES[@]}"; do
  NAMES+=("$q");      URLS+=("$(qurl "${PREFIX}-${q}.fifo")")
  NAMES+=("$q-DLQ");  URLS+=("$(qurl "${PREFIX}-${q}-dlq.fifo")")
done

echo "timestamp,queue,visible,inflight,delayed" > "$OUT"
while true; do
  ts="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  for i in "${!NAMES[@]}"; do
    read -r v f d < <(awsx sqs get-queue-attributes --queue-url "${URLS[$i]}" \
      --attribute-names ApproximateNumberOfMessages ApproximateNumberOfMessagesNotVisible ApproximateNumberOfMessagesDelayed \
      --query 'Attributes.[ApproximateNumberOfMessages,ApproximateNumberOfMessagesNotVisible,ApproximateNumberOfMessagesDelayed]' \
      --output text 2>/dev/null || echo "? ? ?")
    echo "${ts},${NAMES[$i]},${v},${f},${d}" >> "$OUT"
  done
  sleep "$INTERVAL"
done
