---
description: Reglas de persistencia (DynamoDB, una tabla por microservicio, escrituras condicionales atómicas).
paths:
  - "**/persistence/**"
  - "**/repositories/**"
  - "**/domain/**"
  - "infra/**"
---

# Reglas de Persistencia — DynamoDB

## Stack aprobado

- **DynamoDB** on-demand (`PAY_PER_REQUEST`) — dentro del Always Free de 25 GB
- **`@aws-sdk/lib-dynamodb`** (`DynamoDBDocumentClient`) — único cliente aprobado
- **Zod** para validar el documento al leer (defensa contra drift de esquema)

**Prohibido:** RDS, Aurora, cualquier base relacional (cuestan dinero fuera del free tier),
ORMs, `Scan` en rutas calientes, transacciones distribuidas entre servicios.

## Base de datos por microservicio (regla dura)

| Servicio | Tabla | Owner exclusivo |
|----------|-------|-----------------|
| orders | `orders` | sí |
| kitchen | `dishes` | sí |
| warehouse | `inventory` | sí |
| market | `purchases` | sí |
| (todos) | `idempotency` | tabla compartida solo-infra, con TTL |

Un servicio **nunca** lee ni escribe la tabla de otro. Si necesita el dato, lo pide por
evento o por API pública. Esto se verifica en CI revisando los permisos IAM por función.

## Concurrencia: la regla más importante de este proyecto

El inventario es un recurso compartido bajo alta contención. **Jamás** hacer
`read → modify → write`. Siempre escritura condicional atómica:

```ts
// Descontar stock: atómico, sin locks, sin race conditions
await doc.send(new UpdateCommand({
  TableName: 'inventory',
  Key: { ingredient },
  UpdateExpression: 'SET quantity = quantity - :needed, updatedAt = :now',
  ConditionExpression: 'attribute_exists(ingredient) AND quantity >= :needed',
  ExpressionAttributeValues: { ':needed': needed, ':now': now },
  ReturnValues: 'ALL_NEW',
}));
// ConditionalCheckFailedException  →  stock insuficiente  →  evento IngredientsShortage
```

- `ConditionalCheckFailedException` NO es un error técnico: es una **respuesta de negocio**.
  Mapearla a un error de dominio (`InsufficientStockError`), nunca dejarla escapar como 500.
- Las reposiciones usan `ADD quantity :bought` (operación atómica incremental).

## Idempotencia

Tabla `idempotency` con `pk = <servicio>#<eventId>`, atributo `expiresAt` (TTL 24 h).
Insertar con `ConditionExpression: attribute_not_exists(pk)` ANTES de ejecutar el efecto.

## Modelado

- **Claves en el diseño, no improvisadas**: documentar PK/SK y cada GSI con su patrón de acceso.
- **Sin `Scan`** en endpoints de usuario. El dashboard usa GSIs o contadores agregados.
- **IDs**: UUID v7 (ordenables por tiempo) expuestos como string. Nunca exponer claves internas.
- **Timestamps**: `createdAt` / `updatedAt` ISO-8601 UTC, generados en la aplicación.
- **Separación de modelos**: `XxxInput` (entrada) / `XxxResponse` (salida API) / `XxxItem`
  (documento DynamoDB). Nunca devolver el `Item` crudo.

## Semilla inicial

La bodega arranca con **5 unidades de cada uno** de los 10 ingredientes
(`tomato, lemon, potato, rice, ketchup, lettuce, onion, cheese, meat, chicken`).
El seed es idempotente (`attribute_not_exists`) para que no se reinicie en cada despliegue,
salvo que se invoque el endpoint explícito de reset.

## Anti-patrones prohibidos

- `read-modify-write` sobre cantidades
- `Scan` en rutas calientes
- Tablas compartidas entre microservicios
- Devolver el ítem crudo de DynamoDB en la API
- Índices sin patrón de acceso documentado
