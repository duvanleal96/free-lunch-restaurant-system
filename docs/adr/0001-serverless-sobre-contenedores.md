# ADR-0001 — Serverless (AWS Lambda) sobre contenedores en VM

**Estado:** Aceptada · **Fecha:** 2026-10-09

## Contexto

El enunciado pide *"microservicios dockerizados cada uno con su propio Dockerfile **o**
arquitectura Serverless (PLUS)"*, exige soportar una avalancha de comensales sin fallar,
y restringe el despliegue a algo que no genere costos.

## Alternativas evaluadas

| Opción | Costo | Escalado | Ops | Riesgo |
|---|---|---|---|---|
| **A. Lambda + SQS + DynamoDB** | $0 (Always Free) | Automático, por evento | Ninguna | Cold starts |
| B. Docker Compose en EC2 t2.micro | $0 12 meses | Manual; 1 GB RAM es poco | Alta | **Single point of failure** |
| C. Docker en Render/Fly.io | $0 con límites | Limitado | Media | Los free tiers **duermen** por inactividad |
| D. ECS Fargate | ~$15/mes | Bueno | Media | Rompe el objetivo de costo |

## Decisión

**Opción A.** Cada microservicio es un conjunto de funciones Lambda desplegadas con CDK.

Adicionalmente, **cada servicio mantiene su propio `Dockerfile`** y el repositorio incluye un
`docker-compose.yml` que levanta todo contra LocalStack. Esto no es decorativo: da paridad
local real, permite correr tests de integración sin AWS, y satisface también la lectura
literal del requisito "dockerizados".

## Razones

- **Escalado:** el criterio #1 del reto es soportar la avalancha. Lambda escala por evento sin
  que yo configure nada; una VM única no.
- **Robustez:** la opción B concentra los 5 servicios + broker + base en una sola máquina de
  1 GB. Un OOM tumba el sistema entero. Eso contradice el criterio que se está evaluando.
- **Costo:** Lambda (1 M req), SQS (1 M req) y DynamoDB (25 GB) son *Always Free* permanentes.
- **Sin framework HTTP:** el reto prohíbe Express/Nest. Un handler Lambda es una función pura
  sobre un evento — la restricción deja de ser una incomodidad y pasa a ser natural.

## Consecuencias

**Positivas** — escalado y tolerancia a fallos sin código propio; $0; aislamiento por función;
el *PLUS* del enunciado; IAM por función (mínimo privilegio real).

**Negativas** — *cold starts* (mitigado: esbuild, bundles ~1 MB, y el flujo es asíncrono, así que
el gerente nunca espera un arranque en frío); acoplamiento a AWS (mitigado por ADR-0003: el
dominio no importa el SDK, los adaptadores son reemplazables); depurar sistemas distribuidos
es más difícil (mitigado: logs estructurados con `correlationId` propagado + X-Ray).

**Se revisaría si:** se necesitara portabilidad multi-nube, procesos de larga duración
(> 15 min) o conexiones persistentes a gran escala.
