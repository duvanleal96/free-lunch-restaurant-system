---
description: Reglas de backend (Node.js 22 + TypeScript + AWS Lambda, SIN frameworks HTTP). Arquitectura hexagonal + event-driven.
paths:
  - "services/**"
  - "packages/**"
---

# Reglas de Backend — Node.js 22 + TypeScript + Serverless

## Stack aprobado

- **Node.js 22 LTS** + **TypeScript 5.x** (`strict: true`, ESM)
- **AWS Lambda** — unidad de cómputo (handlers puros, sin servidor HTTP embebido)
- **Lambda Function URLs** — exposición HTTP (NO API Gateway: su free tier expira a los 12 meses)
- **SQS FIFO** — bus de eventos en producción
- **DynamoDB** — persistencia (una tabla por microservicio)
- **Zod** — validación de entrada y contratos de eventos
- **esbuild** — bundling
- **Vitest** — testing
- **pnpm workspaces** — monorepo

> **PROHIBIDO POR EL RETO:** Express, Fastify, NestJS, Koa, Hapi o cualquier framework HTTP.
> El parseo HTTP se hace sobre el evento nativo de Lambda (`APIGatewayProxyEventV2`) o
> con `node:http` en el runtime local. Nada más.

**Prohibido además:** ORMs pesados (TypeORM, Prisma), `any` implícito o explícito sin
justificación en comentario, `require()` (solo ESM `import`), estado mutable a nivel de módulo
que no sea un singleton de conexión explícitamente documentado.

## Arquitectura Hexagonal (Ports & Adapters)

```
infrastructure/http   →  application/use-cases  →  domain
infrastructure/events →         ↑                    ↑
infrastructure/persistence ─────┘ (vía PORTS)        │
                                                      └── reglas de negocio puras
```

| Capa | Carpeta | Responsabilidad | Prohibido |
|------|---------|-----------------|-----------|
| **Domain** | `src/domain/` | Entidades, value objects, reglas de negocio, errores de dominio, **puertos** (interfaces) | Imports de `aws-sdk`, `node:*`, I/O de cualquier tipo |
| **Application** | `src/application/` | Casos de uso, orquestación, transacciones lógicas | SDKs concretos, parseo HTTP, SQL/DynamoDB directo |
| **Infrastructure** | `src/infrastructure/` | Adaptadores: handlers Lambda, repos DynamoDB, publishers SQS, clientes HTTP | Reglas de negocio |

**Regla dura:** `src/domain/` no puede importar NADA fuera de `src/domain/` y `@restaurant/contracts`.
Verificable con `dependency-cruiser` en CI.

## Wiring de dependencias (patrón obligatorio)

El *composition root* vive en el handler. Las dependencias se construyen una sola vez
fuera del handler (reuso entre invocaciones en caliente) y se inyectan hacia abajo.

```ts
// src/infrastructure/http/create-order.handler.ts
const repo    = new DynamoOrderRepository(ddbClient, env.ORDERS_TABLE);
const bus     = new SqsEventBus(sqsClient, env.EVENTS_QUEUE_URL);
const useCase = new CreateOrderUseCase(repo, bus, clock, idGenerator);

export const handler = async (event: APIGatewayProxyEventV2) => {
  const body = CreateOrderSchema.parse(JSON.parse(event.body ?? '{}'));
  const result = await useCase.execute(body);
  return json(202, result);
};
```

NUNCA instanciar adaptadores dentro de un caso de uso. NUNCA importar el SDK de AWS
desde `application/` o `domain/`.

## Reglas event-driven (críticas para este dominio)

1. **Todo handler de evento es idempotente.** Antes de procesar, registrar el `eventId`
   en la tabla de idempotencia con `ConditionExpression: attribute_not_exists(pk)`.
   Si ya existe → descartar y retornar éxito.
2. **El orden NO garantiza la correctitud.** La correctitud del inventario vive en
   escrituras condicionales atómicas de DynamoDB, no en el orden del broker.
3. **`MessageGroupId` es parte del diseño**, no un detalle: operaciones sobre el mismo
   ingrediente usan `MessageGroupId = <ingredient>`; operaciones sobre la misma orden
   usan `MessageGroupId = <orderId>`.
4. **Toda cola tiene DLQ** con `maxReceiveCount: 3`.
5. **Publicar eventos SOLO a través del puerto `EventBus`.** Nunca el cliente SQS directo
   desde un caso de uso.
6. **Contratos de eventos versionados** en `@restaurant/contracts` y validados con Zod
   tanto al publicar como al consumir.

## Llamadas a servicios externos (plaza de mercado)

- SIEMPRE detrás de un puerto (`MarketGateway`), nunca `fetch` directo desde un caso de uso.
- SIEMPRE con timeout explícito (`AbortSignal.timeout`), reintentos con backoff exponencial
  + jitter, y circuit breaker.
- `quantitySold: 0` NO es un error de transporte: es una respuesta válida de negocio
  ("no disponible") y se reintenta con su propia política.

## Convenciones de código

- `kebab-case` para archivos, `PascalCase` para clases/tipos, `camelCase` para funciones/variables
- Errores de dominio: clases que extienden `DomainError`, nunca `throw new Error('string')`
- Timestamps: ISO-8601 UTC generados en la app
- Formato de error HTTP consistente: `{ "error": { "code": "...", "message": "...", "traceId": "..." } }`
- Logs estructurados en JSON con `traceId` y `correlationId` propagados por todo el flujo
- Configuración SIEMPRE desde `src/config/env.ts`, validada con Zod al arrancar (fail fast)

## Nomenclatura de archivos

| Artefacto | Convención | Ejemplo |
|-----------|-----------|---------|
| Handler HTTP | `<accion>.handler.ts` | `create-order.handler.ts` |
| Handler de evento | `<evento>.consumer.ts` | `order-created.consumer.ts` |
| Caso de uso | `<accion>.use-case.ts` | `reserve-ingredients.use-case.ts` |
| Puerto | `<nombre>.port.ts` | `event-bus.port.ts` |
| Adaptador | `<tech>-<nombre>.adapter.ts` | `dynamo-inventory.adapter.ts` |
| Entidad | `<nombre>.entity.ts` | `dish.entity.ts` |
| Test | `<archivo>.test.ts` | `reserve-ingredients.use-case.test.ts` |

## Anti-patrones prohibidos

- Cualquier framework HTTP (requisito explícito del reto)
- Lógica de negocio en handlers
- SDK de AWS importado fuera de `src/infrastructure/`
- Consumers no idempotentes
- `read-modify-write` sobre inventario sin `ConditionExpression` (race condition garantizada)
- N llamadas a la plaza de mercado para el mismo ingrediente en paralelo (ver single-flight)
- Secretos o API keys hardcodeadas
- Compartir tablas DynamoDB entre microservicios

## Lineamientos completos

`.claude/docs/lineamientos/dev-guidelines.md`
