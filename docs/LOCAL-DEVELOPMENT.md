# LOCAL-DEVELOPMENT.md

Cómo levantar y ejercitar el sistema completo en tu máquina, sin cuenta de AWS y sin
tocar la API real de la plaza de mercado.

> Todos los comandos de este documento se ejecutaron y verificaron. La salida que
> aparece es real, no ilustrativa.

---

## 1. Requisitos

| | Versión | Por qué |
|---|---|---|
| Node.js | 22 LTS | El runtime de los servicios |
| pnpm | 9 | El monorepo es un workspace de pnpm |
| Docker | con Compose v2 | Levanta los 10 contenedores |

## 2. Arranque

```bash
pnpm install
cp .env.example .env    # opcional: solo si vas a usar la IA
pnpm dev                # un solo comando levanta todo
```

`pnpm dev` hace cuatro cosas en orden: levanta los contenedores, espera a que la API
responda, limpia la caché de Next y arranca el tablero apuntando a la API real.

Ese último punto importa: `web/.env.local` puede traer `NEXT_PUBLIC_USE_MOCK=true`, que
forzaría el modo demostración aunque el backend esté vivo. El script lo sobrescribe.

| Comando | Qué hace |
|---|---|
| `pnpm dev` | Levanta todo |
| `pnpm dev:stop` | Detiene los contenedores |
| `pnpm dev:reset` | Borra volúmenes y empieza de cero |
| `pnpm clean` | Borra cachés de build (`.next`, `dist`, `cdk.out`) |

> **Los comandos funcionan desde cualquier carpeta del repositorio.** Si ves
> `ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL  Command "clean" not found`, estás en un
> subdirectorio con una versión antigua del repo: usa `pnpm -w clean`, que siempre
> ejecuta en la raíz del workspace.

> **Regla práctica:** si ejecutas `pnpm -r build` con el tablero corriendo, después
> necesitas `pnpm clean`. El tablero importa `packages/contracts` desde el código
> fuente, así que recompilarlo en caliente deja a Next con un manifiesto roto.

Si prefieres hacerlo a mano:

```bash
docker compose up -d --build
curl http://localhost:4000/health
```

Cuando termine:

```bash
curl http://localhost:4000/health
# {"ok":true,"orders":"http://orders:8080","ai":"http://ai-insights:8080"}
```

La API queda en **http://localhost:4000**. Solo se publica ese puerto: los
microservicios se alcanzan por la red interna de Docker, así que no hay choques con
otros procesos de tu máquina.

## 3. Qué levanta exactamente

| Contenedor | Rol |
|---|---|
| `orders` `kitchen` `warehouse` `market` `ai-insights` | Los 5 microservicios, con la imagen oficial de Lambda |
| `localstack` | DynamoDB + SQS + SNS |
| `redpanda` + `redpanda-console` | Broker Kafka del adaptador alternativo ([ADR-0002](adr/0002-bus-de-eventos.md)) |
| **`local-gateway`** | Traduce REST → protocolo de invocación de Lambda |
| **`local-poller`** | Equivalente local de los *event source mappings* de AWS |

### Las dos piezas que solo existen en local, y por qué

Los microservicios se empaquetan con `public.ecr.aws/lambda/nodejs:22`. Dentro del
contenedor corre el **Runtime Interface Emulator**, que escucha en el 8080 y habla el
protocolo de invocación de Lambda. Eso tiene dos consecuencias que hay que resolver:

1. **No hay API REST.** `curl http://orders:3000/...` no funciona porque ahí no escucha
   nadie. Por eso existe `local-gateway`: construye el `APIGatewayProxyEventV2` y se lo
   pasa al emulador. En AWS no hace falta — esa función la cumplen las Function URLs.

2. **Nadie invoca los consumers.** En AWS es Lambda quien sondea SQS. Con el emulador no
   hay quien lo haga: sin `local-poller`, los eventos se acumulan en las colas, los
   pedidos se aceptan y **ningún plato se prepara nunca**.

Ambas usan `node:http` y el SDK de AWS, sin frameworks: cumplen la restricción del reto.

## 4. Ejercitar el sistema

```bash
API=http://localhost:4000/api/v1

# Las 6 recetas y el inventario sembrado a 5 (RN-01, RN-02)
curl -s $API/recipes  | jq 'length'
curl -s $API/inventory | jq '.items | map({(.ingredient): .quantity}) | add'

# Pedir 10 platos
curl -s -X POST $API/orders \
  -H 'content-type: application/json' \
  -H "Idempotency-Key: $(uuidgen)" \
  -d '{"quantity":10}' | jq

# Seguir la jornada (los 5 bloques del tablero)
watch -n2 "curl -s $API/dashboard | jq '.stats'"
```

### Resultado real de una corrida de 10 platos

```
stats:       {"totalDelivered":10,"totalInProgress":0,"totalFailed":0,"p95DeliveryMs":4336}
inventario:  tomato 0 · lemon 3 · potato 2 · rice 0 · ketchup 0 ·
             lettuce 5 · onion 1 · cheese 0 · meat 1 · chicken 0
compras:     lettuce | faltaban 1 | vendidas 3 | SUCCESS
             lettuce | faltaban 1 | vendidas 0 | NOT_AVAILABLE
pedido:      COMPLETED -> entregados 10/10
```

Esa corrida verifica en vivo tres reglas de negocio:

- **RN-07** — `faltaban 1 | vendidas 3`: se compra **solo el faltante**, no el total.
- **RN-08** — una compra devolvió `quantitySold: 0` y **ningún plato falló**: el sistema
  reintentó y entregó los 10.
- **RN-06** — el inventario llegó a 0 en varios ingredientes, **nunca a negativo**.

## 5. El tablero

```bash
echo 'NEXT_PUBLIC_API_URL=http://localhost:4000' > web/.env.local
pnpm --filter @restaurant/web dev   # http://localhost:3000
```

Sin `NEXT_PUBLIC_API_URL`, el tablero arranca en **modo demostración** con un simulador
de la jornada en el navegador. Sirve para trabajar la interfaz sin backend, y lo avisa
con una insignia visible.

## 6. Comprobaciones útiles

```bash
# ¿Se perdió algún plato? Las DLQ deben estar siempre a 0.
for q in dish-lifecycle ingredient-reservation ingredient-purchase order-progress; do
  docker compose exec -T localstack awslocal sqs get-queue-attributes \
    --queue-url "http://localstack:4566/000000000000/free-lunch-$q-dlq.fifo" \
    --attribute-names ApproximateNumberOfMessages
done

# La saga, paso a paso
docker compose logs -f local-poller

# Estado limpio para una demo
curl -s -X POST $API/admin/reset
```

## 7. Verificación del código

```bash
pnpm test                       # 447 tests de backend
pnpm --filter @restaurant/web test   # 86 del tablero
pnpm test:coverage              # gate: >= 80 % en dominio
pnpm verify:no-http-framework   # el reto prohíbe Express/Nest
pnpm verify:env-contract        # deriva entre infra y servicios
pnpm arch:check                 # frontera hexagonal (ADR-0003)
```

## 8. Qué NO se puede probar en local

Una sola cosa, y conviene conocerla:

> **`TransactionConflict` de DynamoDB.** Bajo contención real, DynamoDB cancela las
> transacciones con ese código en vez de `ConditionalCheckFailed`. DynamoDB Local no
> reproduce esa semántica, así que el camino de contención solo se ejercita de verdad
> en AWS.

No queda sin cubrir: `services/warehouse/tests/contention.test.ts` prueba el adaptador
**real** contra un cliente falso que sí produce `TransactionConflict`, y
`load/scenarios/burst-500.js` está diseñado para detectarlo en el despliegue. Pero la
prueba que decide es la de AWS.

Todo lo demás —la saga completa, la contención de inventario, el single-flight contra la
plaza, la idempotencia, las compras, la degradación de la IA— sí se ejercita localmente.

## 9. Problemas frecuentes

| Síntoma | Causa | Solución |
|---|---|---|
| `port is already allocated` | Algo ocupa el 4000 | `GATEWAY_PORT=4100 docker compose up -d` |
| Los pedidos se aceptan pero nada se prepara | `local-poller` caído | `docker compose logs local-poller` |
| `Runtime.UserCodeSyntaxError` | Bundle `.js` en vez de `.mjs` | `pnpm -r build` y reconstruir imágenes |
| La IA responde 503 | Sin `GEMINI_API_KEY` | Es el comportamiento correcto (CRITERIO-4.4) |
| Cambios en tablas o colas sin efecto | LocalStack conserva el estado | `pnpm dev:reset` |
| `__webpack_modules__[moduleId] is not a function` | Recompilaste `packages/*` con el tablero corriendo: el manifiesto de Next apunta a módulos que ya no existen | `pnpm clean && pnpm dev` |
| 502 con varias peticiones a la vez | El emulador de Lambda es monoinstancia y revienta con concurrencia | Ya mitigado: la pasarela encola por destino |
| Un cambio en el código no surte efecto en el contenedor | `--force-recreate` NO reconstruye la imagen | `docker compose build <servicio>` y revisa que no falle |
