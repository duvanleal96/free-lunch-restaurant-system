# ADR-0002 — SQS FIFO como bus de eventos, detrás de un puerto `EventBus`

**Estado:** Aceptada · **Fecha:** 2026-10-09

## Contexto

El reto pide diseñar la comunicación entre microservicios *"pensando en escalabilidad y
mantenibilidad"*. El dominio tiene un requisito de concurrencia muy concreto: las operaciones
sobre un mismo ingrediente no deben pisarse, y no se debe llamar N veces en paralelo a la
plaza de mercado por el mismo ingrediente.

Mi preferencia inicial era **Apache Kafka**.

## Alternativas evaluadas

| Opción | Costo real | Orden por clave | Ops | Veredicto |
|---|---|---|---|---|
| **A. SQS FIFO + SNS FIFO** | $0 (1 M req Always Free) | `MessageGroupId` | Ninguna | **Elegida** |
| B. Amazon MSK (Kafka gestionado) | ~$150/mes; MSK Serverless con cargo base por hora | Particiones | Baja | **Descartada: no es gratis** |
| C. Kafka/Redpanda auto-hospedado | $0 + una VM | Particiones | **Alta** | Single point of failure |
| D. Aiven free Kafka | $0, sin tarjeta | Particiones | Baja | **Se apaga por inactividad**; 5 topics × 2 particiones |
| E. HTTP síncrono entre servicios | $0 | N/A | Baja | Acopla, no absorbe ráfagas, fallos en cascada |

## Decisión

**Producción: SQS FIFO**, con un topic SNS FIFO para fan-out. **El dominio publica contra un
puerto `EventBus`**, nunca contra el SDK:

```ts
// packages/platform/src/domain/event-bus.port.ts
export interface EventBus {
  publish(event: DomainEvent, opts: { groupId: string; dedupeId: string }): Promise<void>;
}
```

Adaptadores: `SqsFifoEventBus` (producción) · `KafkaEventBus` sobre Redpanda
(`docker-compose` local) · `InMemoryEventBus` (tests unitarios).

## Razones

**Lo que yo quería de Kafka era una sola propiedad:** que las operaciones sobre un mismo
ingrediente se serialicen. `MessageGroupId = <ingrediente>` en SQS FIFO hace exactamente lo
mismo que particionar por key en Kafka — y encima SQS solo entrega **un mensaje en vuelo por
grupo**, lo que me da *single-flight* gratis contra la API de la plaza.

Lo que Kafka añade (replay del log, retención larga, event sourcing) es valioso pero **no lo
necesita este dominio**, y cuesta dinero o una VM que sería el punto único de falla que el
reto penaliza.

**`MessageGroupId` es una decisión de diseño, no un detalle de configuración:**

| Cola | `MessageGroupId` | Efecto buscado |
|---|---|---|
| `dish-lifecycle` | `dishId` | Paralelismo alto: tantos consumidores como platos |
| `ingredient-purchase` | `ingredient` | Máx. 1 compra concurrente por ingrediente (anti thundering-herd) |
| `order-progress` | `orderId` | Contadores de la orden sin pisarse |

> **Importante:** el orden del broker **no** es la garantía de correctitud del inventario.
> Esa garantía está en la escritura condicional atómica de DynamoDB (ADR-0004). FIFO aporta
> equidad entre comensales, deduplicación y control de concurrencia — no corrección.

## Consecuencias

**Positivas** — $0; DLQ y reintentos sin escribir código; consumidores que escalan solos;
diseño demostrablemente agnóstico al broker (el adaptador Kafka lo prueba, no solo lo afirma).

**Negativas** — sin replay histórico (aceptable: no se hace event sourcing); el paralelismo
de Lambda sobre FIFO está acotado por el número de grupos activos (en la cola de compras eso
es *deseado*); SNS FIFO queda fuera de Always Free (< USD 0.02 al volumen de la demo).

**Se revisaría si:** se necesitara replay/auditoría del log de eventos, o múltiples
consumidores independientes releyendo el mismo histórico.
