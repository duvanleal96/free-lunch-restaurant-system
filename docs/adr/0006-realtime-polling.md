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

---

## Revisión — 2026-10-13: las Function URLs no sirvieron

Este ADR descartó API Gateway porque su free tier caduca a los 12 meses, y eligió las
Function URLs por ser gratis de forma permanente. **El despliegue real invalidó esa
elección.**

Las cuentas AWS nuevas traen activado el **bloqueo de acceso público de Lambda**. La
documentación es explícita: *"by default, Lambda blocks public access to your functions.
This restriction includes function URLs, even if you set the AuthType parameter to NONE"*.
La URL devuelve 403 **antes de llegar a la función** —cero logs, `AccessDeniedException`—
pese a que la configuración sea correcta:

- `AuthType: NONE` ✔
- Política de recursos con `Principal: *` y `lambda:InvokeFunctionUrl` ✔

Y no hay forma programática de desactivarlo: la operación `PutPublicAccessBlockConfig`
no existe en el AWS CLI v2, ni en el v1, ni en boto3 (se revisaron las 85 operaciones
del modelo de servicio de Lambda). La consola tampoco ofrecía el conmutador.

**Decisión actualizada:** la API pública pasa a un **HTTP API de API Gateway v2**.

| | Function URL | HTTP API |
|---|---|---|
| Costo | gratis siempre | 1M req/mes gratis 12 meses, luego USD 1/millón |
| Bloqueo en cuentas nuevas | **sí, insalvable** | no |

El argumento original —evitar un free tier que caduca— **sigue siendo correcto en
abstracto, pero es irrelevante aquí**: el reto vive semanas, no años, y a este volumen
el costo posterior son centavos. Una ventaja teórica no vale nada si impide desplegar.

Las Function URLs se conservan como salidas del stack: si alguien despliega en una
cuenta sin el bloqueo, son una alternativa válida y gratuita.

> **Lo que esto enseña:** el costo no era el único eje de decisión, y el que faltaba
> —*¿se puede desplegar siquiera?*— solo apareció al desplegar de verdad. Ninguna
> cantidad de análisis previo lo habría encontrado.

**Se revisaría si:** el producto creciera a muchos usuarios concurrentes o exigiera latencia
sub-segundo. La migración sería local al hook `use-dashboard` — el backend no cambiaría.
