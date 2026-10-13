# 🍽 Jornada de Almuerzo Gratis

Sistema de microservicios que automatiza de punta a punta la jornada de donación de comida de
un restaurante: el gerente pide *N* platos con un botón y el sistema asigna recetas aleatorias,
reserva ingredientes, compra en la plaza de mercado lo que falte y entrega cada plato —
sin intervención manual.

**Reto técnico Backend Developer · Alegra**

| | |
|---|---|
| 🌐 **Aplicación** | *(pendiente de despliegue)* · `pnpm deploy` |
| 📋 **Planeación** | [`docs/PLANNING.md`](docs/PLANNING.md) |
| 🏛 **Arquitectura** | [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) · [`docs/adr/`](docs/adr/) |
| 💻 **Desarrollo local** | [`docs/LOCAL-DEVELOPMENT.md`](docs/LOCAL-DEVELOPMENT.md) |
| 🧪 **QA y carga** | [`docs/output/qa/`](docs/output/qa/) · [`load/`](load/) |
| 🔌 **API** | [`docs/API.md`](docs/API.md) |
| 🤖 **Bonus de IA** | [`docs/AI-STRATEGY.md`](docs/AI-STRATEGY.md) |
| 🚀 **Despliegue** | [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) |

---

## El problema difícil

No es llamar un endpoint y restar stock. Es **contención sobre un recurso escaso bajo ráfaga**:
si 50 platos necesitan tomate y la bodega tiene 5, hay seis formas de equivocarse
(inventario negativo, thundering herd contra la plaza, sobrecompra, deadlock por reserva
parcial, pérdida de pedidos, bloqueo por un proveedor que responde `0`).

Dos piezas cargan casi todo el peso:

- **`TransactWriteItems`** descuenta los N ingredientes de un plato **todo-o-nada**.
  Elimina el inventario negativo y el deadlock sin un solo lock.
- **`MessageGroupId = <ingrediente>`** en la cola de compras. SQS FIFO entrega un mensaje en
  vuelo por grupo → *single-flight* gratis contra la API de la plaza.

> La correctitud del inventario **no depende del orden del broker**: vive en la escritura
> condicional atómica de DynamoDB. FIFO aporta equidad y control de concurrencia, no corrección.

## Arquitectura

```
   Gerente ──▶ Next.js (Vercel) ──▶ orders-service (Lambda Function URL)
                      ▲                      │ OrderPlaced
                      │ polling 2s           ▼
                      └──────────  SNS FIFO · restaurant-events
                                             │
                        ┌──────────┬─────────┴────┬──────────────┐
                     kitchen   warehouse       market       ai-insights
                     dishes    inventory      purchases       Gemini
                                                  │
                                                  └─▶ plaza de mercado (Alegra)
```

Cinco microservicios, cada uno con su `Dockerfile` y su tabla DynamoDB exclusiva.
Arquitectura hexagonal: el dominio no conoce AWS.

## Stack

**Node.js 22 · TypeScript strict · AWS Lambda · SQS FIFO · DynamoDB · Zod · AWS CDK**
**Next.js 15 · React 19 · Tailwind · TanStack Query** · **Gemini**

> **Sin frameworks HTTP** (Express/Nest/Fastify) — requisito del reto, verificado en CI.

## Ejecución local

```bash
pnpm install
pnpm dev          # levanta todo: backend, infraestructura y tablero
```

| | |
|---|---|
| 🖥 Tablero | http://localhost:3000 |
| 🔌 API | http://localhost:4000 |

`Ctrl+C` detiene el tablero y deja los contenedores vivos.
`pnpm dev:stop` para todo · `pnpm dev:reset` empieza de cero.

Pedir platos y ver la jornada avanzar:

```bash
API=http://localhost:4000/api/v1
curl -s -X POST $API/orders -H 'content-type: application/json' \
  -H "Idempotency-Key: $(uuidgen)" -d '{"quantity":10}'
watch -n2 "curl -s $API/dashboard | jq '.stats'"
```

El tablero:

```bash
echo 'NEXT_PUBLIC_API_URL=http://localhost:4000' > web/.env.local
pnpm --filter @restaurant/web dev   # http://localhost:3000
```

Guía completa, incluido qué **no** se puede probar en local y por qué:
[`docs/LOCAL-DEVELOPMENT.md`](docs/LOCAL-DEVELOPMENT.md).

## Verificación

```bash
pnpm test                       # 447 tests de backend
pnpm --filter @restaurant/web test   # 86 del tablero
pnpm test:coverage              # gate: >= 80 % en dominio
pnpm verify:no-http-framework   # el reto prohíbe Express/Nest
pnpm verify:env-contract        # deriva entre infra y servicios
pnpm arch:check                 # frontera hexagonal (ADR-0003)
```

## Estructura

```
docs/            Planeación, arquitectura, estrategia de IA y 7 ADRs
packages/
  contracts/     Esquemas Zod de eventos y API — única fuente de tipos
  platform/      Puerto EventBus + adaptadores, idempotencia, retry, logger
services/        orders · kitchen · warehouse · market · ai-insights
infra/           AWS CDK
web/             Dashboard del gerente
load/            Escenarios k6
.github/ .claude/  Framework ASDD (specs, agentes, reglas)
```

## Metodología

Desarrollado con **ASDD (Agent Spec-Driven Development)**: el requerimiento de negocio se
convierte en una spec técnica revisada y aprobada, y solo entonces los agentes implementan.

```
requirements/free-lunch-journey.md
  → .github/specs/free-lunch-journey.spec.md  (APPROVED)
    → [backend ∥ frontend ∥ infra] → [tests] → QA
```

La spec es la fuente de verdad: cada tarea de código y cada test trazan a un criterio
de aceptación (`CRITERIO-x.y`) y a una regla de negocio (`RN-xx`).

## Costo

Objetivo **USD 0.00**. Lambda, SQS y DynamoDB dentro de las cuotas Always Free;
Vercel, Gemini y GitHub Actions en sus tiers gratuitos.
Hay una lista de servicios AWS prohibidos (NAT Gateway, ALB, RDS, MSK...) verificada en CI.
Ver [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md).
