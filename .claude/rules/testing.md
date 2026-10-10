---
description: Principios de testing. Aplica a cualquier framework. Framework: Vitest (backend y frontend) + Testcontainers (integración) + Playwright (E2E) + k6 (carga).
paths:
  - "**/tests/**"
  - "**/__tests__/**"
  - "**/*.test.*"
  - "**/*.spec.*"
  - "**/test_*.py"
---

# Reglas de Testing

## Referencia de Stack
Lee `.claude/rules/backend.md` para:
- Framework de testing del proyecto (Vitest) y herramientas de mock
- Herramientas de mock y fixtures
- Comandos para ejecutar tests

## Principios Universales (independiente del framework)

### Estructura AAA obligatoria
```
// GIVEN — preparar datos y contexto
// WHEN  — ejecutar la acción bajo prueba
// THEN  — verificar el resultado esperado
```

### Pirámide de Testing
| Nivel | % recomendado | Qué cubre |
|-------|--------------|-----------|
| **Unitarios** | ~70% | Lógica de negocio aislada con mocks |
| **Integración** | ~20% | Flujos entre capas, endpoints HTTP |
| **E2E** | ~10% | Flujos críticos de usuario |

### Reglas de Oro del Testing
- **Independencia** — cada test se puede ejecutar solo, en cualquier orden
- **Aislamiento** — mockear SIEMPRE dependencias externas (DB, APIs, auth, tiempo)
- **Determinismo** — sin `sleep()`, sin dependencia de fechas reales, sin datos de producción
- **Cobertura mínima ≥ 80%** en lógica de negocio (quality gate bloqueante en CI)
- **Nombres descriptivos** — `<función> <escenario> <resultado esperado>` en `describe`/`it`
- **Un assert lógico por test** — si necesitas varios, separar en tests distintos

### Por cada unidad cubrir
- ✅ Happy path — datos válidos, flujo exitoso
- ❌ Error path — excepción esperada, respuesta de error
- 🔲 Edge case — vacío, duplicado, límites, permisos

## Anti-patrones Prohibidos
- Tests que dependen del orden de ejecución
- Llamadas reales a servicios externos (DB, APIs, auth)
- `console.log` / `print` permanentes en tests
- Lógica condicional dentro de un test (if/else)
- Datos de producción real en fixtures

## Estrategia de Regresión
- **Smoke suite** (`@smoke`): happy paths críticos → corre en cada PR
- **Regresión completa** (`@regression`): todo → corre nightly o pre-release
- Un test con `@critico` entra automáticamente al smoke suite

## Tests obligatorios de este dominio

Estos cuatro prueban la tesis central de la arquitectura. **Ninguno es opcional** y ninguno
puede recortarse por falta de tiempo:

| Test | Qué demuestra |
|---|---|
| `inventory never goes negative under 100 concurrent reservations` | La escritura condicional atómica funciona (ADR-0004) |
| `50 shortages for the same ingredient trigger coalesced purchases` | El single-flight por `MessageGroupId` evita el thundering herd (ADR-0002) |
| `replaying the same eventId produces a single effect` | Los consumers son idempotentes (ADR-0005) |
| `two dishes with crossed ingredients both make progress` | `TransactWriteItems` elimina el deadlock por reserva parcial |

Además, el gateway de la plaza se mockea devolviendo `quantitySold: 0` de forma sostenida:
el sistema debe seguir operando sin bloquearse ni marcar platos como `FAILED`.
