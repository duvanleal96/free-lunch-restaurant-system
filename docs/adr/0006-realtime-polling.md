# ADR-0006 — Tiempo real mediante polling de 2 segundos

**Estado:** Aceptada · **Fecha:** 2026-10-09

## Contexto

El reto pide que el gerente *"pueda visualizar la operación en tiempo real"*, con cinco
bloques: órdenes en preparación, inventario, historial de compras, historial de pedidos y recetas.

## Alternativas evaluadas

| Opción | Costo | Complejidad | Latencia percibida |
|---|---|---|---|
| **A. Polling 2 s sobre `GET /dashboard`** | $0 | Baja | ~1 s promedio |
| B. API Gateway WebSocket | Free tier **solo 12 meses**; luego por conexión-minuto | Alta: registro y limpieza de conexiones en DynamoDB | Inmediata |
| C. SSE con Lambda response streaming | Se paga la **duración completa** de cada conexión abierta | Media | Inmediata |
| D. Polling 10 s | $0 | Baja | Se siente lento |

## Decisión

**Opción A:** un endpoint agregado `GET /dashboard` que devuelve los cinco bloques en una sola
respuesta, consumido con TanStack Query y `refetchInterval: 2000`.

## Razones

- **La opción C tiene una trampa de costos poco obvia:** con Lambda se paga por duración, así
  que una conexión SSE abierta 10 minutos factura 600 segundos de cómputo. Cinco pestañas
  abiertas toda la tarde consumirían el presupuesto Always Free entero sin transferir casi nada.
- **La opción B expira.** El free tier de WebSocket de API Gateway dura 12 meses; además obliga
  a gestionar el ciclo de vida de conexiones en DynamoDB, que es código con bugs propios.
- **A 2 segundos el gerente percibe "instantáneo".** La saga tarda segundos (incluye llamadas a
  la plaza); refrescar más rápido no mostraría nada nuevo.
- Con `placeholderData: keepPreviousData` no hay parpadeo: la tabla se actualiza en sitio.

**Presupuesto:** 1 pestaña × 2 s = 1.800 req/hora. Veinte horas de demo ≈ 36.000 invocaciones,
holgadamente dentro del millón mensual de Lambda.

## Consecuencias

**Positivas** — $0; sin estado de conexión que gestionar; se recupera solo de cortes de red;
funciona detrás de cualquier proxy; trivial de testear.

**Negativas** — hasta 2 s de latencia (imperceptible aquí); peticiones aunque no cambie nada
(mitigado: `ETag` + `304 Not Modified`, y pausa automática cuando la pestaña pierde el foco).

**Se revisaría si:** el producto creciera a muchos usuarios concurrentes o exigiera latencia
sub-segundo. La migración sería local al hook `use-dashboard` — el backend no cambiaría.
