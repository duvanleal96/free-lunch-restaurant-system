# ADR-0003 — Arquitectura hexagonal (ports & adapters) en cada microservicio

**Estado:** Aceptada · **Fecha:** 2026-10-09

## Contexto

El reto evalúa *"calidad del código y mejores prácticas"* y pide organizar el repositorio
*"como si un equipo de ingenieros fuera a trabajar sobre él en el futuro"*. Además, el ADR-0001
introduce un acoplamiento a AWS que conviene contener.

## Decisión

Cada microservicio se estructura en tres capas, con la regla de dependencia apuntando siempre
hacia adentro:

```
src/
├── domain/          ← entidades, value objects, reglas de negocio, PUERTOS (interfaces)
├── application/     ← casos de uso: orquestan el dominio a través de puertos
└── infrastructure/  ← ADAPTADORES: handlers Lambda, DynamoDB, SQS, cliente de la plaza
```

**Regla dura, verificada en CI con `dependency-cruiser`:** `src/domain/` no puede importar
nada fuera de sí mismo y de `@restaurant/contracts`. Ni `@aws-sdk/*`, ni `node:*`, ni I/O.
Si alguien la rompe, el build falla.

## Razones

- **Las 11 reglas de negocio quedan testeables sin infraestructura.** El test de
  "el inventario nunca queda negativo" corre en milisegundos contra objetos en memoria,
  no contra DynamoDB.
- **Los puertos hacen real la promesa del ADR-0002.** Decir "el diseño es agnóstico al broker"
  solo vale si existen dos adaptadores funcionando. Existen.
- **Un equipo puede repartirse el trabajo** por adaptador sin colisionar en el dominio.

## Puertos del sistema

| Puerto | Adaptador de producción | Adaptador de test |
|---|---|---|
| `EventBus` | `SqsFifoEventBus` | `InMemoryEventBus` |
| `InventoryRepository` | `DynamoInventoryRepository` | `InMemoryInventoryRepository` |
| `MarketGateway` | `AlegraMarketGateway` (HTTP) | `FakeMarketGateway` (devuelve 0 a voluntad) |
| `IdempotencyStore` | `DynamoIdempotencyStore` | `InMemoryIdempotencyStore` |
| `Clock` / `IdGenerator` | reales | deterministas |
| `LlmProvider` | `GeminiProvider` | `StubLlmProvider` |

`Clock` e `IdGenerator` son puertos a propósito: sin ellos los tests dependerían del reloj y
del azar, y dejarían de ser deterministas. La selección aleatoria de receta se inyecta igual.

## Consecuencias

**Positivas** — dominio testeable y portable; tests rápidos y deterministas; cambiar de broker
o de base no toca la lógica de negocio; los límites son explícitos para quien llegue nuevo.

**Negativas** — más archivos e indirección de la que pediría un CRUD (justificado: este sistema
no es un CRUD, su valor está en las reglas de concurrencia); el equipo debe conocer el patrón.

**Riesgo a vigilar:** que `packages/platform` termine acumulando lógica de negocio y se
convierta en acoplamiento entre servicios. Solo puede contener contratos e infraestructura.
