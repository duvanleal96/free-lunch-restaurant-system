#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# Paridad local con el CDK: crea en LocalStack las MISMAS 5 tablas, el topic
# SNS FIFO, las 4 colas FIFO con sus DLQs y las suscripciones filtradas por
# tipo de evento que `infra/lib/*-stack.ts` crean en AWS.
#
# LocalStack lo ejecuta solo al estar listo (/etc/localstack/init/ready.d).
# Es idempotente: todos los `create-*` de AWS lo son si los atributos coinciden.
# ---------------------------------------------------------------------------
set -euo pipefail

REGION="${AWS_DEFAULT_REGION:-us-east-1}"
PREFIX="free-lunch"
TOPIC_NAME="restaurant-events.fifo"
MAX_RECEIVE_COUNT=3
INITIAL_STOCK=5

echo "==> [1/5] Tablas DynamoDB (on-demand)"

awslocal dynamodb create-table --table-name "${PREFIX}-orders" \
  --attribute-definitions \
      AttributeName=orderId,AttributeType=S \
      AttributeName=idempotencyKey,AttributeType=S \
      AttributeName=status,AttributeType=S \
      AttributeName=createdAt,AttributeType=S \
  --key-schema AttributeName=orderId,KeyType=HASH \
  --billing-mode PAY_PER_REQUEST \
  --global-secondary-indexes \
      '[{"IndexName":"byIdempotencyKey","KeySchema":[{"AttributeName":"idempotencyKey","KeyType":"HASH"}],"Projection":{"ProjectionType":"ALL"}},
        {"IndexName":"byCreatedAt","KeySchema":[{"AttributeName":"status","KeyType":"HASH"},{"AttributeName":"createdAt","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}}]' \
  >/dev/null 2>&1 || echo "    orders ya existe"

awslocal dynamodb create-table --table-name "${PREFIX}-dishes" \
  --attribute-definitions \
      AttributeName=dishId,AttributeType=S \
      AttributeName=orderId,AttributeType=S \
      AttributeName=status,AttributeType=S \
      AttributeName=createdAt,AttributeType=S \
      AttributeName=updatedAt,AttributeType=S \
  --key-schema AttributeName=dishId,KeyType=HASH \
  --billing-mode PAY_PER_REQUEST \
  --global-secondary-indexes \
      '[{"IndexName":"byOrder","KeySchema":[{"AttributeName":"orderId","KeyType":"HASH"},{"AttributeName":"createdAt","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}},
        {"IndexName":"byStatus","KeySchema":[{"AttributeName":"status","KeyType":"HASH"},{"AttributeName":"updatedAt","KeyType":"RANGE"}],"Projection":{"ProjectionType":"INCLUDE","NonKeyAttributes":["orderId","recipeId","createdAt","deliveredAt","attempts"]}}]' \
  >/dev/null 2>&1 || echo "    dishes ya existe"

awslocal dynamodb create-table --table-name "${PREFIX}-inventory" \
  --attribute-definitions AttributeName=ingredient,AttributeType=S \
  --key-schema AttributeName=ingredient,KeyType=HASH \
  --billing-mode PAY_PER_REQUEST \
  >/dev/null 2>&1 || echo "    inventory ya existe"

awslocal dynamodb create-table --table-name "${PREFIX}-purchases" \
  --attribute-definitions \
      AttributeName=purchaseId,AttributeType=S \
      AttributeName=ingredient,AttributeType=S \
      AttributeName=createdAt,AttributeType=S \
  --key-schema AttributeName=purchaseId,KeyType=HASH \
  --billing-mode PAY_PER_REQUEST \
  --global-secondary-indexes \
      '[{"IndexName":"byIngredient","KeySchema":[{"AttributeName":"ingredient","KeyType":"HASH"},{"AttributeName":"createdAt","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}}]' \
  >/dev/null 2>&1 || echo "    purchases ya existe"

awslocal dynamodb create-table --table-name "${PREFIX}-idempotency" \
  --attribute-definitions AttributeName=pk,AttributeType=S \
  --key-schema AttributeName=pk,KeyType=HASH \
  --billing-mode PAY_PER_REQUEST \
  >/dev/null 2>&1 || echo "    idempotency ya existe"

awslocal dynamodb update-time-to-live --table-name "${PREFIX}-idempotency" \
  --time-to-live-specification "Enabled=true,AttributeName=expiresAt" \
  >/dev/null 2>&1 || true

echo "==> [2/5] Topic SNS FIFO"
TOPIC_ARN=$(awslocal sns create-topic \
  --name "${TOPIC_NAME}" \
  --attributes FifoTopic=true,ContentBasedDeduplication=false \
  --query TopicArn --output text)
echo "    ${TOPIC_ARN}"

# ---------------------------------------------------------------------------
# create_queue <base-name> <lista-de-eventType-separada-por-comas>
# Crea la DLQ, la cola FIFO con redrive (maxReceiveCount=3) y la suscripción
# al topic con filtro por tipo de evento.
# ---------------------------------------------------------------------------
create_queue() {
  local base="$1"; local events="$2"

  local dlq_url; dlq_url=$(awslocal sqs create-queue \
    --queue-name "${PREFIX}-${base}-dlq.fifo" \
    --attributes FifoQueue=true \
    --query QueueUrl --output text)
  local dlq_arn; dlq_arn=$(awslocal sqs get-queue-attributes \
    --queue-url "${dlq_url}" --attribute-names QueueArn \
    --query 'Attributes.QueueArn' --output text)

  local redrive; redrive=$(printf '{\"deadLetterTargetArn\":\"%s\",\"maxReceiveCount\":\"%s\"}' "${dlq_arn}" "${MAX_RECEIVE_COUNT}")

  local url; url=$(awslocal sqs create-queue \
    --queue-name "${PREFIX}-${base}.fifo" \
    --attributes "$(printf '{"FifoQueue":"true","VisibilityTimeout":"180","RedrivePolicy":"%s"}' "$(echo "${redrive}" | sed 's/"/\\"/g')")" \
    --query QueueUrl --output text)
  local arn; arn=$(awslocal sqs get-queue-attributes \
    --queue-url "${url}" --attribute-names QueueArn \
    --query 'Attributes.QueueArn' --output text)

  local allowlist; allowlist=$(echo "${events}" | awk -F, '{for(i=1;i<=NF;i++){printf "%s\"%s\"", (i>1?",":""), $i}}')
  local filter; filter=$(printf '{\"eventType\":[%s]}' "${allowlist}")

  awslocal sns subscribe \
    --topic-arn "${TOPIC_ARN}" \
    --protocol sqs \
    --notification-endpoint "${arn}" \
    --attributes "$(printf '{"RawMessageDelivery":"true","FilterPolicy":"%s"}' "$(echo "${filter}" | sed 's/"/\\"/g')")" \
    >/dev/null

  echo "    ${PREFIX}-${base}.fifo  <-  ${events}"
}

echo "==> [3/5] Colas SQS FIFO + DLQ + suscripciones filtradas"
# MessageGroupId = dishId  -> paralelismo alto
create_queue "dish-lifecycle"          "OrderPlaced,IngredientsReserved"
# MessageGroupId = dishId | ingredient
create_queue "ingredient-reservation"  "DishCreated,IngredientsPurchased,PurchaseFailed,DishFailed"
# MessageGroupId = ingredient -> MÁX. 1 compra concurrente por ingrediente
create_queue "ingredient-purchase"     "IngredientsShortage"
# MessageGroupId = orderId -> contadores sin pisarse
create_queue "order-progress"          "DishDelivered,DishFailed"

echo "==> [4/5] Parámetro SSM de la API key de Gemini (placeholder local)"
awslocal ssm put-parameter \
  --name "/free-lunch/gemini/api-key" \
  --type SecureString \
  --value "${GEMINI_API_KEY:-local-stub-key}" \
  --overwrite >/dev/null 2>&1 || true

echo "==> [5/5] Semilla idempotente del inventario (RN-01: 5 unidades x 10 ingredientes)"
NOW=$(date -u +"%Y-%m-%dT%H:%M:%S.000Z")
for ingredient in tomato lemon potato rice ketchup lettuce onion cheese meat chicken; do
  if awslocal dynamodb put-item \
      --table-name "${PREFIX}-inventory" \
      --item "{\"ingredient\":{\"S\":\"${ingredient}\"},\"quantity\":{\"N\":\"${INITIAL_STOCK}\"},\"totalConsumed\":{\"N\":\"0\"},\"totalPurchased\":{\"N\":\"0\"},\"updatedAt\":{\"S\":\"${NOW}\"}}" \
      --condition-expression "attribute_not_exists(ingredient)" >/dev/null 2>&1; then
    echo "    + ${ingredient}: ${INITIAL_STOCK}"
  else
    echo "    = ${ingredient}: ya existía, se preserva"
  fi
done

echo "==> LocalStack listo. El sistema completo arranca sin tocar AWS."
