#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# Lanzador de pruebas de carga de Free Lunch.
#
#   bash load/run.sh <smoke|load|stress|spike|soak|burst-500> [argumentos extra de k6...]
#
# Qué hace, en orden:
#   1. PREFLIGHT DE LA PLAZA: lee a dónde apunta el servicio `market` (variable
#      MARKET_API_BASE_URL del contenedor local o de la Lambda) y ABORTA si contiene
#      "alegra.com". Es la defensa real contra martillear un sistema ajeno.
#   2. Exige colas y DLQ vacías (estado inicial limpio) salvo ALLOW_DIRTY_QUEUES=yes.
#   3. Arranca load/scripts/observe.sh (profundidad de colas -> CSV).
#   4. Ejecuta k6 con MARKET_MODE=stub.
#   5. Espera a que las colas se asienten (un mensaje condenado tarda ~9 min en llegar a la
#      DLQ: 3 recepciones x 180 s de visibilidad) y emite el veredicto del lado del sistema:
#      DLQ > 0 => FALLO aunque k6 haya pasado. En AWS añade TransactionConflict, throttles
#      y errores de Lambda de CloudWatch.
#
# Variables:
#   TARGET=local|aws        (defecto local)
#   BASE_URL                local: http://localhost:3001 · aws: la Function URL de orders (obligatoria)
#   STUB_URL                local: http://localhost:4010 (habilita stats del stub en burst-500)
#   ALLOW_RESET=yes         obligatorio en aws (los escenarios llaman a POST /admin/reset)
#   SETTLE_TIMEOUT_S=720    espera máxima del paso 5
#   AWS_PROFILE/AWS_REGION  credenciales de AWS para TARGET=aws (SSO/OIDC; nunca en el repo)
# El resto (DASH_VUS, SHAPE, ...) se pasa como variable de entorno y se reenvía a k6.
# ---------------------------------------------------------------------------
set -euo pipefail

cd "$(dirname "$0")/.."

SCENARIO="${1:?uso: bash load/run.sh <smoke|load|stress|spike|soak|burst-500> [args k6]}"
shift || true
TARGET="${TARGET:-local}"
PREFIX="free-lunch"
QUEUES=(dish-lifecycle ingredient-reservation ingredient-purchase order-progress)
FILE="load/scenarios/${SCENARIO}.js"

if [[ "$SCENARIO" == "market-contract-check" ]]; then
  echo "market-contract-check toca la plaza REAL y no se lanza desde run.sh. Léelo y ejecútalo a mano." >&2
  exit 1
fi
[[ -f "$FILE" ]] || { echo "No existe $FILE" >&2; exit 1; }
command -v k6 >/dev/null || { echo "Falta k6 (https://k6.io/docs/get-started/installation/)" >&2; exit 1; }

if [[ "$TARGET" == "local" ]]; then
  export BASE_URL="${BASE_URL:-http://localhost:3001}"
  AWS_ENDPOINT="http://localhost:4566"
  export AWS_ACCESS_KEY_ID="${AWS_ACCESS_KEY_ID:-test}" AWS_SECRET_ACCESS_KEY="${AWS_SECRET_ACCESS_KEY:-test}"
  export AWS_DEFAULT_REGION="${AWS_DEFAULT_REGION:-us-east-1}"
else
  : "${BASE_URL:?TARGET=aws exige BASE_URL (output OrdersApiUrl del CDK)}"
  export BASE_URL
  AWS_ENDPOINT=""
  if [[ "${ALLOW_RESET:-}" != "yes" ]]; then
    echo "ABORTADO: contra AWS los escenarios hacen POST /admin/reset. Exporta ALLOW_RESET=yes si es lo que quieres." >&2
    exit 1
  fi
fi
export AWS_ENDPOINT
HAVE_AWS=0; command -v aws >/dev/null && HAVE_AWS=1
awsx() { aws ${AWS_ENDPOINT:+--endpoint-url "$AWS_ENDPOINT"} "$@"; }

# ------------------------------------------------------------ 1. preflight de la plaza
echo "==> [1/5] Preflight: ¿a dónde apunta el servicio market?"
if [[ "$TARGET" == "local" ]]; then
  MARKET_URL="$(docker inspect "${PREFIX}-market" --format '{{range .Config.Env}}{{println .}}{{end}}' 2>/dev/null \
    | sed -n 's/^MARKET_API_BASE_URL=//p' || true)"
else
  [[ $HAVE_AWS -eq 1 ]] || { echo "Falta aws CLI para verificar el destino de la plaza." >&2; exit 2; }
  MARKET_URL="$(aws lambda get-function-configuration --function-name "${PREFIX}-market" \
    --query 'Environment.Variables.MARKET_API_BASE_URL' --output text 2>/dev/null || true)"
fi
echo "    MARKET_API_BASE_URL = ${MARKET_URL:-<no se pudo leer>}"
if [[ -z "${MARKET_URL}" || "${MARKET_URL}" == "None" ]]; then
  echo "ABORTADO: no se pudo verificar el destino de la plaza. Sin verificación no hay carga." >&2; exit 2
fi
if [[ "${MARKET_URL}" == *alegra.com* ]]; then
  cat >&2 <<'MSG'
ABORTADO: el servicio market apunta a la plaza REAL de Alegra (recruitment.alegra.com).
Es un sistema de terceros: no se le aplica carga. Apunta market al stub:
  local: docker run -d --name market-stub --network free-lunch_free-lunch -p 4010:4010 \
           -v "$PWD/load/market-stub":/app:ro node:22-alpine node /app/server.mjs
         MARKET_API_BASE_URL=http://market-stub:4010 docker compose up -d market
  aws:   cdk deploy --context marketApiBaseUrl=<Function URL del stub>   (ver doc §3)
MSG
  exit 2
fi
echo "    OK: no es alegra.com."

# --------------------------------------------------- 2. colas limpias antes de empezar
queue_url() {
  if [[ -n "$AWS_ENDPOINT" ]]; then echo "$AWS_ENDPOINT/000000000000/$1"
  else awsx sqs get-queue-url --queue-name "$1" --query QueueUrl --output text; fi
}
queue_sum() { # visibles + en vuelo + retrasados
  local out
  out="$(awsx sqs get-queue-attributes --queue-url "$(queue_url "$1")" \
    --attribute-names ApproximateNumberOfMessages ApproximateNumberOfMessagesNotVisible ApproximateNumberOfMessagesDelayed \
    --query 'Attributes.[ApproximateNumberOfMessages,ApproximateNumberOfMessagesNotVisible,ApproximateNumberOfMessagesDelayed]' \
    --output text 2>/dev/null || echo "0 0 0")"
  # shellcheck disable=SC2086
  set -- $out
  echo $(( ${1:-0} + ${2:-0} + ${3:-0} ))
}

echo "==> [2/5] Colas y DLQ en estado inicial"
if [[ $HAVE_AWS -eq 1 ]]; then
  DIRTY=0
  for q in "${QUEUES[@]}"; do
    for name in "${PREFIX}-${q}.fifo" "${PREFIX}-${q}-dlq.fifo"; do
      n="$(queue_sum "$name")"
      if [[ "$n" != "0" ]]; then echo "    $name tiene $n mensaje(s)"; DIRTY=1; fi
    done
  done
  if [[ $DIRTY -eq 1 && "${ALLOW_DIRTY_QUEUES:-}" != "yes" ]]; then
    echo "ABORTADO: hay mensajes residuales; contaminarían las invariantes. Espera, purga o ALLOW_DIRTY_QUEUES=yes." >&2
    exit 4
  fi
  echo "    OK"
else
  echo "    (sin aws CLI: no se pueden comprobar las colas; la verificación de DLQ al final se omite)"
fi

# ----------------------------------------------------- 3. observador de colas en segundo plano
mkdir -p load/results
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
START_ISO="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
CSV="load/results/${SCENARIO}-${STAMP}-queues.csv"
OBS_PID=""
if [[ $HAVE_AWS -eq 1 ]]; then
  echo "==> [3/5] Observador de colas -> $CSV"
  TARGET="$TARGET" bash load/scripts/observe.sh "$CSV" &
  OBS_PID=$!
  trap '[[ -n "$OBS_PID" ]] && kill "$OBS_PID" 2>/dev/null || true' EXIT
else
  echo "==> [3/5] Observador de colas omitido (sin aws CLI)"
fi

# ----------------------------------------------------------------------- 4. k6
echo "==> [4/5] k6 run $FILE  (TARGET=$TARGET, BASE_URL=$BASE_URL)"
K6_ENV=(-e "BASE_URL=$BASE_URL" -e "MARKET_MODE=stub")
for v in PROFILE ALLOW_RESET STUB_URL SHAPE ORDERS_MANY QTY_EACH INGRESS_CONCURRENCY DRAIN_TIMEOUT_S DRAIN_BUDGET_S \
         STALL_S POLL_S DASH_VUS HOLD ORDER_RATE_PER_MIN ORDER_QTY ORDER_EVERY_S DURATION ALLOW_SHORT_SOAK \
         SPIKE_RPS BASE_RPS STAGES_RPS STAGE_MIN; do
  if [[ -n "${!v:-}" ]]; then K6_ENV+=(-e "$v=${!v}"); fi
done
SUMMARY="load/results/${SCENARIO}-${STAMP}-summary.json"
set +e
k6 run "${K6_ENV[@]}" --summary-export "$SUMMARY" "$@" "$FILE"
K6_EXIT=$?
set -e

# --------------------------------------------- 5. veredicto del lado del sistema
echo "==> [5/5] Veredicto del lado del sistema"
SYSTEM_FAIL=0

if [[ $HAVE_AWS -eq 1 ]]; then
  # Un mensaje que falla en el consumer reaparece tras 6 x 30 s = 180 s; llega a la DLQ en la 4a
  # recepción (~9 min). Si k6 cortó por "stall" antes, hay que esperar para ver la evidencia.
  SETTLE="${SETTLE_TIMEOUT_S:-720}"
  echo "    esperando (máx ${SETTLE}s) a que las colas principales se vacíen..."
  DEADLINE=$(( $(date +%s) + SETTLE ))
  while :; do
    PENDING=0
    for q in "${QUEUES[@]}"; do PENDING=$(( PENDING + $(queue_sum "${PREFIX}-${q}.fifo") )); done
    if [[ $PENDING -eq 0 || $(date +%s) -ge $DEADLINE ]]; then break; fi
    sleep 20
  done
  echo "    mensajes aún en colas principales: $PENDING"
fi

if [[ -n "$OBS_PID" ]]; then kill "$OBS_PID" 2>/dev/null || true; OBS_PID=""; fi
END_ISO="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

if [[ $HAVE_AWS -eq 1 ]]; then
  for q in "${QUEUES[@]}"; do
    n="$(queue_sum "${PREFIX}-${q}-dlq.fifo")"
    printf '    DLQ %-24s %s mensaje(s)\n' "$q" "$n"
    if [[ "$n" != "0" ]]; then
      SYSTEM_FAIL=1
      echo "      muestra (visibility 0, no se consume):"
      awsx sqs receive-message --queue-url "$(queue_url "${PREFIX}-${q}-dlq.fifo")" --max-number-of-messages 3 \
        --visibility-timeout 0 --query 'Messages[].Body' --output text 2>/dev/null | cut -c1-300 | sed 's/^/        /' || true
    fi
  done

  if [[ "$TARGET" == "aws" ]]; then
    echo "    --- CloudWatch ($START_ISO .. $END_ISO). Las métricas pueden tardar unos minutos en aparecer."
    metric() { # namespace metric dimName dimValue
      aws cloudwatch get-metric-statistics --namespace "$1" --metric-name "$2" \
        --dimensions "Name=$3,Value=$4" --start-time "$START_ISO" --end-time "$END_ISO" \
        --period 60 --statistics Sum --query 'sum(Datapoints[].Sum)' --output text 2>/dev/null || echo "?"
    }
    for t in inventory dishes orders purchases; do
      printf '    DynamoDB %-10s TransactionConflict=%s  ThrottledRequests=%s\n' "$t" \
        "$(metric AWS/DynamoDB TransactionConflict TableName "${PREFIX}-$t")" \
        "$(metric AWS/DynamoDB ThrottledRequests TableName "${PREFIX}-$t")"
    done
    for s in orders kitchen warehouse market; do
      printf '    Lambda   %-10s Errors=%s  Throttles=%s  Invocations=%s\n' "$s" \
        "$(metric AWS/Lambda Errors FunctionName "${PREFIX}-$s")" \
        "$(metric AWS/Lambda Throttles FunctionName "${PREFIX}-$s")" \
        "$(metric AWS/Lambda Invocations FunctionName "${PREFIX}-$s")"
    done
    echo "    ConditionalCheckFailed por ingrediente y TransactionConflict en logs: ver doc §5 (Logs Insights)."
  else
    echo "    Ocurrencias de TransactionConflict en los logs del warehouse local:"
    docker logs "${PREFIX}-warehouse" --since "$START_ISO" 2>&1 | grep -c 'TransactionConflict' | sed 's/^/      /' || true
    echo "    NOTA: LocalStack/DynamoDB Local no garantiza reproducir TransactionConflict real; la prueba concluyente es en AWS."
  fi
fi

if [[ "$SCENARIO" == "soak" && -f "$SUMMARY" ]] && command -v jq >/dev/null; then
  jq -r '"    soak, deriva del p95 del dashboard: early=\(.metrics["http_req_duration{ep:dashboard,phase:early}"]["p(95)"] // "n/d") ms  late=\(.metrics["http_req_duration{ep:dashboard,phase:late}"]["p(95)"] // "n/d") ms"' "$SUMMARY" || true
fi

echo
echo "    resumen k6 : $SUMMARY"
if [[ $HAVE_AWS -eq 1 ]]; then echo "    colas (CSV): $CSV"; fi
if [[ $K6_EXIT -ne 0 || $SYSTEM_FAIL -ne 0 ]]; then
  echo "RESULTADO: FALLO (k6 exit=$K6_EXIT, DLQ no vacía=$SYSTEM_FAIL)" >&2
  exit 1
fi
echo "RESULTADO: OK"
