# Requerimiento — Jornada de Almuerzo Gratis

| Campo | Valor |
|---|---|
| **ID** | REQ-001 |
| **Fuente** | Reto Técnico Q2-2026 — Backend Developer Node.js (Alegra) |
| **Estado** | LISTO PARA SPEC |
| **Fecha** | 2026-10-09 |
| **Prioridad** | Crítica (es el alcance completo del reto) |

---

## 1. Contexto de negocio

Un restaurante lanza una jornada de donación de comida gratis. Esperan una **avalancha de
comensales**, cada uno recibe un plato aleatorio de las 6 recetas del menú.

Hoy el proceso es **100 % manual**: el gerente presiona un botón, la cocina elige una receta,
pide ingredientes a la bodega y, si no hay, va a comprarlos a la plaza de mercado.
Gestionar esto pedido por pedido en un evento masivo es inviable.

**Problema a resolver:** automatizar de punta a punta la solicitud de platos, la gestión de
ingredientes y la entrega, optimizando los tiempos; y dar al gerente —que **no es técnico**—
una interfaz donde vea la operación en tiempo real.

## 2. Actores

| Actor | Tipo | Descripción |
|---|---|---|
| **Gerente** | Humano | Dispara pedidos y supervisa. Exigente, pro-tecnología, no técnico. |
| **Cocina** | Sistema | Asigna receta aleatoria y prepara el plato. |
| **Bodega** | Sistema | Custodia el inventario. Arranca con 5 unidades de cada ingrediente. |
| **Plaza de mercado** | Externo | API de Alegra. Vende cantidades aleatorias, a veces 0. |

## 3. Flujo funcional (textual, según enunciado)

1. El gerente presiona un botón que envía una orden a la cocina para preparar **X** platos.
2. La cocina selecciona recetas **aleatorias** de un total de **6** disponibles.
3. Cada receta tiene **al menos un** ingrediente de la lista cerrada de 10.
4. Por cada plato, la cocina pide los ingredientes a la bodega.
5. Si la bodega no tiene suficiente, **compra lo faltante** en la plaza de mercado.
6. El endpoint recibe `ingredient` y retorna `{ "quantitySold": n }`. Si `n = 0`, el
   ingrediente **no está disponible** en ese momento. Compra exitosa ⇔ `n > 0`.
7. La cocina entrega el plato **solo cuando tiene todos los ingredientes**. Al prepararlo,
   se descuentan del inventario.

### Contrato de la plaza de mercado (verificado 2026-10-09)

```
GET https://recruitment.alegra.com/api/farmers-market/buy?ingredient=<nombre>
→ 200 { "quantitySold": 4 }     // compra exitosa
→ 200 { "quantitySold": 0 }     // no disponible, reintentar
Latencia observada: 0.34 s – 0.68 s
```

## 4. Historias de usuario

### HU-01 — Solicitar platos
```
Como    Gerente
Quiero  presionar un botón e indicar cuántos platos preparar
Para    atender la avalancha de comensales sin gestionar pedido por pedido
```
- El sistema acepta la solicitud **inmediatamente** (procesamiento asíncrono).
- Debe tolerar alta demanda: múltiples pedidos concurrentes y lotes grandes.
- Debe ser idempotente ante doble clic o reintento de red.

### HU-02 — Preparación automática del plato
```
Como    Cocina
Quiero  asignar una receta aleatoria y conseguir sus ingredientes sin intervención humana
Para    que el plato se entregue en el menor tiempo posible
```
- Receta elegida al azar entre las 6.
- Si falta stock, se compra automáticamente; si la plaza devuelve 0, se reintenta.
- El plato se entrega **solo** con todos los ingredientes; el consumo descuenta inventario.

### HU-03 — Visibilidad en tiempo real
```
Como    Gerente (no técnico)
Quiero  ver la operación en una sola pantalla y en lenguaje claro
Para    saber si la jornada va bien sin preguntarle a nadie
```
Debe visualizar, como mínimo:
- Órdenes **en preparación** (con su estado actual)
- **Inventario** de la bodega
- **Historial de compras** en la plaza
- **Historial de pedidos**
- **Recetas disponibles** con sus ingredientes

### HU-04 — Asistente de IA (Bonus)
```
Como    Gerente
Quiero  entender qué está pasando y qué debo hacer, en español y sin tecnicismos
Para    tomar decisiones durante la jornada sin ser técnico
```
- Resumen ejecutivo en lenguaje natural del estado de la jornada.
- Detección de cuellos de botella de ingredientes y recomendación de acción.
- Preguntas libres sobre la operación, respondidas con datos reales del sistema.

## 5. Reglas de negocio

| ID | Regla |
|---|---|
| RN-01 | La bodega inicia con **exactamente 5 unidades** de cada uno de los 10 ingredientes. |
| RN-02 | Existen **exactamente 6 recetas**, cada una con **≥ 1** ingrediente de la lista cerrada. |
| RN-03 | La receta de cada plato se asigna de forma **aleatoria**. |
| RN-04 | Un plato se entrega **solo** cuando están disponibles **todos** sus ingredientes. |
| RN-05 | Al preparar el plato, los ingredientes se **descuentan** del inventario. |
| RN-06 | El inventario **nunca** puede quedar negativo. |
| RN-07 | Solo se compra en la plaza la **cantidad faltante**, no la cantidad total. |
| RN-08 | `quantitySold = 0` significa "no disponible": se reintenta, no se falla el plato. |
| RN-09 | Toda compra en la plaza se registra en el historial, exitosa o no. |
| RN-10 | El estado del sistema **sobrevive reinicios** (persistencia obligatoria). |
| RN-11 | Ningún pedido se pierde ante fallos transitorios de un servicio. |

## 6. Restricciones técnicas (del enunciado, no negociables)

| # | Restricción |
|---|---|
| RT-01 | Stack: Node.js / TypeScript / JavaScript o Serverless framework. |
| RT-02 | **PROHIBIDO** Express, NestJS o cualquier framework HTTP equivalente. |
| RT-03 | Arquitectura de **microservicios**, cada uno con su propio `Dockerfile`; Serverless suma. |
| RT-04 | Interfaz web con los 5 bloques de visualización de HU-03. |
| RT-05 | Desplegado en servidor público, **sin generar costos** (idealmente AWS free tier). |
| RT-06 | Repositorio GitHub **privado**, con `scouting@alegra.com` como colaborador. |
| RT-07 | Documento de planificación (`PLANNING.md`) en la carpeta de documentación. |
| RT-08 | Funcionalidad de IA integrada en el código y **funcional en el despliegue**. |
| RT-09 | Automatización total: del pedido a la entrega, sin intervención manual. |
| RT-10 | Persistencia que sobrevive reinicios. |

## 7. Criterios de aceptación del reto (Definition of Done del entregable)

- [ ] Pedir 50 platos de una sola vez no pierde ni duplica ningún plato.
- [ ] El inventario nunca queda negativo bajo concurrencia.
- [ ] Un reinicio de cualquier servicio no pierde estado ni órdenes en vuelo.
- [ ] La plaza devolviendo `0` repetidamente no bloquea ni falla el sistema.
- [ ] El dashboard refleja los 5 bloques y se actualiza solo.
- [ ] La IA responde con datos reales del sistema desplegado.
- [ ] Cobertura de tests ≥ 80 % en lógica de dominio.
- [ ] URL pública funcionando y costo facturado = **USD 0.00**.

## 8. Fuera de alcance

Autenticación y usuarios · Pagos · Multi-restaurante o multi-tenant ·
Gestión del menú por UI (las 6 recetas son fijas) · Internacionalización ·
App móvil nativa.

## 9. Preguntas abiertas (resueltas por decisión propia, documentadas en ADR)

| Pregunta | Decisión | ADR |
|---|---|---|
| ¿Qué 6 recetas? | Definidas por el candidato; ver spec | — |
| ¿Cuántos reintentos ante `quantitySold: 0`? | Backoff exponencial, sin límite duro, con circuit breaker | ADR-0005 |
| ¿Broker de eventos? | SQS FIFO en prod, puerto agnóstico con adaptador Kafka local | ADR-0002 |
| ¿Tiempo real: WebSocket o polling? | Polling 2 s en v1 | ADR-0006 |
