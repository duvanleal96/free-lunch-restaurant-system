# CLAUDE.md — Free Lunch Restaurant System

Sistema de automatización de la **Jornada de Almuerzo Gratis**. Reto técnico Backend Developer.

Este repositorio opera bajo la metodología **ASDD (Agent Spec-Driven Development)**.
Ver `.github/AGENTS.md` para las Reglas de Oro y `README.md` para el stack.

## Regla de Oro del repositorio

> **Ningún agente escribe código de producción si no existe una spec con `status: APPROVED`
> en `.github/specs/`.** Sin excepciones.

## Restricción no negociable del reto

**PROHIBIDO cualquier framework HTTP en el backend** (Express, Fastify, NestJS, Koa, Hapi).
Los handlers son funciones Lambda puras sobre el evento nativo. Esta restricción viene del
enunciado y su violación invalida la entrega.

## Flujo ASDD

```
requirements/<f>.md → /generate-spec → specs/<f>.spec.md (APPROVED)
   → [backend ∥ frontend ∥ db] → [tests BE ∥ tests FE] → QA → Docs
```

| Comando | Qué hace |
|---|---|
| `/asdd-orchestrate <feature>` | Orquesta el flujo completo |
| `/generate-spec <feature>` | Genera spec técnica |
| `/implement-backend <feature>` | Implementa el backend según la spec aprobada |
| `/implement-frontend <feature>` | Implementa el frontend según la spec aprobada |
| `/unit-testing <feature>` | Suite de tests |
| `/gherkin-case-generator` · `/risk-identifier` · `/performance-analyzer` | QA |

## Reglas activas por path

| Path | Regla |
|---|---|
| `services/**`, `packages/**` | `.claude/rules/backend.md` |
| `web/**` | `.claude/rules/frontend.md` |
| `**/persistence/**`, `infra/**` | `.claude/rules/database.md` |
| `**/*.test.ts` | `.claude/rules/testing.md` |
| `.github/specs/**` | `.claude/rules/specs.md` |

## Documentos de planeación (leer antes de implementar)

| Documento | Contenido |
|---|---|
| `docs/PLANNING.md` | Plan de ejecución de 7 días, riesgos, criterios de aceptación |
| `docs/ARCHITECTURE.md` | Diagramas, contratos de eventos, decisiones de diseño |
| `docs/AI-STRATEGY.md` | Enfoque estratégico y stack del Bonus de IA |
| `docs/adr/` | Decisiones arquitectónicas con su contexto y trade-offs |
| `docs/LOCAL-DEVELOPMENT.md` | Cómo levantar y ejercitar el sistema en local |
| `docs/API.md` | Referencia de la API pública |

## Diccionario de Dominio

Términos canónicos — usar EXACTAMENTE estos en specs, código, eventos y UI.
La columna `code` es el identificador literal en TypeScript.

| Término (ES) | `code` | Definición | Sinónimos rechazados |
|---|---|---|---|
| **Gerente** | `manager` | Único actor humano. Dispara pedidos y observa la operación. No es técnico. | Admin, usuario, dueño |
| **Pedido** | `Order` | Solicitud del gerente de preparar *N* platos. Agregado raíz de `orders`. | Orden de compra, request |
| **Plato** | `Dish` | Unidad individual a preparar. Un `Order` de N genera N `Dish`. Agregado raíz de `kitchen`. | Comida, item, producto |
| **Receta** | `Recipe` | Una de las 6 definiciones fijas: nombre + lista de ingredientes con cantidad. | Menú, fórmula |
| **Ingrediente** | `Ingredient` | Uno de los 10 valores del enum cerrado. SIEMPRE en inglés y minúscula. | Insumo, material |
| **Bodega** | `warehouse` | Microservicio dueño del inventario. Arranca con 5 unidades de cada ingrediente. | Almacén, storage, stock service |
| **Inventario** | `Inventory` | Cantidad disponible por ingrediente en la bodega. | Stock, existencias |
| **Cocina** | `kitchen` | Microservicio que asigna receta, orquesta la saga del plato y lo entrega. | Chef, producción |
| **Plaza de mercado** | `market` | Microservicio que compra a la API externa de Alegra. | Proveedor, mercado, supplier |
| **Compra** | `Purchase` | Intento de adquisición de un ingrediente en la plaza. Se registra siempre, exitosa o no. | Orden de compra, transacción |
| **Reserva** | `Reservation` | Bloqueo atómico de ingredientes en la bodega para un plato concreto. | Apartado, hold |
| **Faltante** | `Shortage` | Diferencia entre lo requerido y lo disponible. Dispara compra en la plaza. | Déficit, missing |
| **Entrega** | `delivery` | Momento en que el plato pasa a `DELIVERED`. Solo ocurre con TODOS los ingredientes. | Despacho, salida |
| **Jornada** | `Journey` | La sesión completa del evento de almuerzo gratis. Unidad de reporte para la IA. | Evento, sesión, turno |
| **Copiloto** | `copilot` | Asistente IA del gerente (Gemini + function calling sobre herramientas de solo lectura). | Chatbot, bot, asistente |
| **Briefing** | `briefing` | Resumen ejecutivo en lenguaje natural del estado de la jornada, generado por IA. | Reporte, informe |

### Enum cerrado de ingredientes (valor literal, inmutable)

```ts
type Ingredient =
  | 'tomato' | 'lemon'  | 'potato' | 'rice'   | 'ketchup'
  | 'lettuce'| 'onion'  | 'cheese' | 'meat'   | 'chicken';
```

### Máquina de estados de un `Dish` (única fuente de verdad)

```
PENDING → RECIPE_ASSIGNED → AWAITING_INGREDIENTS ⇄ PURCHASING
                                     ↓
                                 PREPARING → DELIVERED
                                     ↓
                                  FAILED  (solo tras agotar la política de reintentos)
```

### Reglas de nomenclatura

- Ingredientes y nombres de receta: **inglés** (contrato con la API de Alegra).
- Estados y tipos de evento: **inglés en SCREAMING_SNAKE / PascalCase**.
- Toda la copy visible al gerente: **español**.
- Eventos de dominio en pasado: `OrderPlaced`, `DishPrepared`, `IngredientsPurchased`.
