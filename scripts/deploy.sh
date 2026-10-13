#!/usr/bin/env bash
# Despliegue a AWS con los controles de costo por delante, no por detrás.
#
# El orden no es casual: primero se verifica EN QUÉ CUENTA estás, después se crea el
# presupuesto, y solo entonces se despliega. Un `AWS_PROFILE` mal puesto es exactamente
# como un proyecto personal acaba en la cuenta de una empresa, y una alarma de gasto
# creada después del despliegue avisa tarde.
set -euo pipefail
cd "$(dirname "$0")/.."

ALERT_EMAIL="${ALERT_EMAIL:-}"
BUDGET_USD="${BUDGET_USD:-1}"
GEMINI_PARAM="${GEMINI_PARAM:-/free-lunch/gemini/api-key}"
# Por defecto los consumidores arrancan APAGADOS: el long-polling de SQS es el mayor
# costo del sistema y no tiene sentido pagarlo mientras nadie mira la demo.
EVENT_SOURCES="${EVENT_SOURCES:-false}"

die() { echo "✗ $*" >&2; exit 1; }

# ---------------------------------------------------------------- 1. identidad
echo "▸ Verificando en qué cuenta vas a desplegar…"
IDENTITY="$(aws sts get-caller-identity --output json 2>/dev/null)" \
  || die "No hay credenciales activas. Ejecuta 'aws configure --profile <perfil>' y 'export AWS_PROFILE=<perfil>'."

ACCOUNT_ID="$(echo "$IDENTITY" | node -p 'JSON.parse(require("fs").readFileSync(0,"utf8")).Account')"
ARN="$(echo "$IDENTITY" | node -p 'JSON.parse(require("fs").readFileSync(0,"utf8")).Arn')"
REGION="$(aws configure get region || echo us-east-1)"

echo "    cuenta : ${ACCOUNT_ID}"
echo "    perfil : ${AWS_PROFILE:-default}"
echo "    región : ${REGION}"
echo "    arn    : ${ARN}"

# Candado contra el error caro: desplegar en la cuenta equivocada.
if [ -n "${FREE_LUNCH_ACCOUNT_ID:-}" ]; then
  [ "$ACCOUNT_ID" = "$FREE_LUNCH_ACCOUNT_ID" ] \
    || die "La cuenta activa (${ACCOUNT_ID}) NO es la esperada (${FREE_LUNCH_ACCOUNT_ID}). Revisa AWS_PROFILE."
  echo "    ✔ coincide con FREE_LUNCH_ACCOUNT_ID"
else
  echo
  read -r -p "¿Es ESTA tu cuenta personal y no la de tu empresa? [escribe 'si'] " ok
  [ "$ok" = "si" ] || die "Cancelado. Exporta FREE_LUNCH_ACCOUNT_ID=${ACCOUNT_ID} para no repetir esta pregunta."
fi

[ -n "$ALERT_EMAIL" ] || die "Falta ALERT_EMAIL. Ejemplo: ALERT_EMAIL=tu@correo.com bash scripts/deploy.sh"

# ------------------------------------------------------- 2. presupuesto ANTES
echo "▸ Creando presupuesto de USD ${BUDGET_USD} (antes de desplegar nada)…"
BUDGET_JSON="$(mktemp)"; SUBS_JSON="$(mktemp)"
cat > "$BUDGET_JSON" <<JSON
{"BudgetName":"free-lunch-guardrail","BudgetLimit":{"Amount":"${BUDGET_USD}","Unit":"USD"},
 "TimeUnit":"MONTHLY","BudgetType":"COST"}
JSON
cat > "$SUBS_JSON" <<JSON
[{"Notification":{"NotificationType":"ACTUAL","ComparisonOperator":"GREATER_THAN",
   "Threshold":80,"ThresholdType":"PERCENTAGE"},
  "Subscribers":[{"SubscriptionType":"EMAIL","Address":"${ALERT_EMAIL}"}]},
 {"Notification":{"NotificationType":"FORECASTED","ComparisonOperator":"GREATER_THAN",
   "Threshold":100,"ThresholdType":"PERCENTAGE"},
  "Subscribers":[{"SubscriptionType":"EMAIL","Address":"${ALERT_EMAIL}"}]}]
JSON
aws budgets create-budget --account-id "$ACCOUNT_ID" \
  --budget "file://${BUDGET_JSON}" --notifications-with-subscribers "file://${SUBS_JSON}" \
  >/dev/null 2>&1 && echo "    ✔ presupuesto creado" || echo "    • ya existía (o sin permiso): continúo"
rm -f "$BUDGET_JSON" "$SUBS_JSON"

# ------------------------------------------------------------- 3. clave de IA
if [ -n "${GEMINI_API_KEY:-}" ]; then
  echo "▸ Guardando la clave de Gemini en SSM (cifrada)…"
  aws ssm put-parameter --name "$GEMINI_PARAM" --type SecureString \
    --value "$GEMINI_API_KEY" --overwrite >/dev/null
  echo "    ✔ ${GEMINI_PARAM}"
else
  echo "▸ Sin GEMINI_API_KEY: la IA degradará a 503 (CRITERIO-4.4). El resto funciona."
fi

# -------------------------------------------------------------- 4. bootstrap
if ! aws cloudformation describe-stacks --stack-name CDKToolkit >/dev/null 2>&1; then
  echo "▸ Bootstrap del CDK (solo la primera vez)…"
  (cd infra && npx cdk bootstrap "aws://${ACCOUNT_ID}/${REGION}" -c alertEmail="$ALERT_EMAIL")
fi

# --------------------------------------------- 4.5 límite de concurrencia
# Las cuentas AWS nuevas arrancan con un tope de 10 ejecuciones concurrentes en TODA la
# cuenta (no 1000), y Lambda exige dejar al menos 10 SIN reservar. Con ese tope reservar
# es imposible y el despliegue falla a mitad, dejando el stack en ROLLBACK.
LIMIT="$(aws lambda get-account-settings --query 'AccountLimit.ConcurrentExecutions' --output text 2>/dev/null || echo 0)"
NEEDED=75  # suma de RESERVED_CONCURRENCY + los 10 que Lambda exige libres
if [ "$LIMIT" -lt "$NEEDED" ] 2>/dev/null; then
  RESERVE=false
  echo "▸ Concurrencia de la cuenta: ${LIMIT}. Insuficiente para reservar (hacen falta ${NEEDED})."
  echo "    Se despliega SIN concurrencia reservada. El presupuesto de USD ${BUDGET_USD} y los"
  echo "    event sources apagados siguen acotando el costo."
  echo "    Para levantar el tope: Service Quotas → Lambda → Concurrent executions (es gratis)."
else
  RESERVE=true
  echo "▸ Concurrencia de la cuenta: ${LIMIT}. Se reserva por función."
fi

# ---------------------------------------------------------------- 5. deploy
echo "▸ Desplegando los 4 stacks (event sources: ${EVENT_SOURCES})…"
(cd infra && npx cdk deploy --all --require-approval never \
   -c alertEmail="$ALERT_EMAIL" \
   -c geminiApiKeyParameter="$GEMINI_PARAM" \
   -c eventSourcesEnabled="$EVENT_SOURCES" \
   -c reserveConcurrency="$RESERVE")

# ------------------------------------------------------------ 6. smoke test
echo "▸ Obteniendo la URL pública…"
API_URL="$(aws cloudformation describe-stacks --stack-name free-lunch-services \
  --query "Stacks[0].Outputs[?contains(OutputKey,'Orders')].OutputValue | [0]" --output text 2>/dev/null || true)"

if [ -n "$API_URL" ] && [ "$API_URL" != "None" ]; then
  API_URL="${API_URL%/}"
  echo "    ${API_URL}"
  echo "▸ Smoke test…"
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 30 "${API_URL}/api/v1/recipes" || echo 000)"
  [ "$code" = "200" ] && echo "    ✔ GET /api/v1/recipes -> 200" || echo "    ⚠ GET /api/v1/recipes -> ${code} (la primera invocación puede tardar)"
  echo
  echo "Para el tablero:  NEXT_PUBLIC_API_URL=${API_URL}"
else
  echo "    ⚠ No se pudo leer la URL. Míralo con: aws cloudformation describe-stacks --stack-name free-lunch-services"
fi

echo
if [ "$EVENT_SOURCES" = "false" ]; then
  echo "⚠ Los consumidores están APAGADOS: los pedidos se aceptan pero no se preparan."
  echo "  Enciéndelos para la demo con:  pnpm demo:on"
  echo "  Y apágalos al terminar con:    pnpm demo:off"
fi
