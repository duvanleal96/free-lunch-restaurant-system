# ADR-0004 — DynamoDB, una tabla por microservicio

**Estado:** Aceptada · **Fecha:** 2026-10-09

## Contexto

El reto exige que *"el estado del sistema sobreviva reinicios"* y deja la elección libre.
El dominio tiene un requisito de concurrencia severo: el inventario es un recurso escaso
bajo contención de decenas de platos simultáneos.

## Alternativas evaluadas

| Opción | Costo | Concurrencia | Veredicto |
|---|---|---|---|
| **A. DynamoDB on-demand** | $0 (25 GB Always Free) | `ConditionExpression` + `TransactWriteItems` | **Elegida** |
| B. RDS PostgreSQL | **Fuera del free tier permanente** | `SELECT FOR UPDATE` | Rompe el objetivo de costo |
| C. Redis (ElastiCache) | No tiene free tier | `DECRBY` atómico | Costo; además es caché, no durabilidad |
| D. Estado en memoria | $0 | N/A | **Viola el requisito de persistencia** |

## Decisión

**DynamoDB on-demand**, con **una tabla por microservicio** (`orders`, `dishes`, `inventory`,
`purchases`) más una tabla `idempotency` compartida solo a nivel de infraestructura, con TTL.

Un servicio nunca lee ni escribe la tabla de otro. Se hace cumplir con **políticas IAM por
función**, no por convención: la Lambda de `kitchen` literalmente no tiene permiso sobre la
tabla `inventory`.

## La razón de fondo: concurrencia sin locks

```ts
// Descontar stock: atómico, sin locks, sin race conditions
await doc.send(new UpdateCommand({
  TableName: 'inventory',
  Key: { ingredient },
  UpdateExpression: 'SET quantity = quantity - :needed',
  ConditionExpression: 'attribute_exists(ingredient) AND quantity >= :needed',
  ExpressionAttributeValues: { ':needed': needed },
}));
```

Si no hay stock, DynamoDB lanza `ConditionalCheckFailedException`. **Eso no es un error
técnico: es una respuesta de negocio.** Se mapea a `InsufficientStockError` del dominio y
dispara el evento `IngredientsShortage`. Nunca se escapa como un 500.

**Para un plato con N ingredientes se usa `TransactWriteItems`**: los N descuentos ocurren
todo-o-nada en una sola operación. Esto elimina el deadlock por reserva parcial (riesgo R6):
no existe un estado intermedio en el que un plato retenga `meat` mientras espera `cheese`.

**Reposición:** `ADD quantity :bought`, también atómico e incremental.

## Modelado

| Tabla | PK | SK | Notas |
|---|---|---|---|
| `inventory` | `ingredient` | — | 10 ítems. Semilla idempotente con 5 unidades c/u |
| `dishes` | `dishId` | — | GSI `byOrder` (`orderId`) y `byStatus` para el dashboard |
| `orders` | `orderId` | — | Contador `deliveredCount` incrementado con `ADD` atómico |
| `purchases` | `purchaseId` | — | GSI `byIngredient`; registra intentos exitosos y fallidos |
| `idempotency` | `pk = <servicio>#<eventId>` | — | TTL 24 h; insert con `attribute_not_exists` |

**Sin `Scan` en rutas calientes:** el dashboard lee por GSI y contadores agregados.

## Consecuencias

**Positivas** — $0 permanente; concurrencia correcta sin locks distribuidos; durabilidad
y réplica multi-AZ gestionadas; aislamiento real entre servicios vía IAM; TTL automático.

**Negativas** — modelar por patrón de acceso exige diseñar las claves de antemano (hecho arriba);
sin JOINs ni consultas ad-hoc (aceptable: los patrones son conocidos y fijos); `TransactWriteItems`
cuesta el doble de WCU (irrelevante dentro del free tier) y topa en 100 ítems (nuestras recetas
tienen máximo 5).

**Se revisaría si:** aparecieran consultas analíticas ad-hoc, o relaciones many-to-many complejas.
