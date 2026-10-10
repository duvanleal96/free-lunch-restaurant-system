---
description: Reglas de frontend (Next.js 15 + React 19 + TypeScript + Tailwind CSS). Panel operativo del gerente.
paths:
  - "web/**"
---

# Reglas de Frontend — Next.js 15 + React 19 + Tailwind

## Stack aprobado

- **Next.js 15** (App Router) + **React 19** + **TypeScript strict**
- **Tailwind CSS v4** + **shadcn/ui** para primitivas accesibles
- **TanStack Query v5** — fetching, caché y refetch por intervalo (tiempo real por polling)
- **Zod** — validación de respuestas de la API (reusa `@restaurant/contracts`)
- **Vitest** + **Testing Library** + **Playwright** (E2E del flujo crítico)
- Deploy en **Vercel** (free tier)

**Prohibido:** Redux, MobX, `fetch` directo dentro de componentes, CSS global fuera de
`globals.css`, `any`, librerías de componentes pesadas (MUI, AntD, Chakra).

> El veto del reto a Express/Nest aplica al **backend**. Next.js en el frontend es válido:
> es el framework de UI, no un framework HTTP de servidor de negocio.

## Arquitectura por capas

```
lib/api (services) → hooks (TanStack Query) → components → app/ (rutas)
```

| Capa | Carpeta | Responsabilidad | Prohibido |
|------|---------|-----------------|-----------|
| `lib/api/` | Clientes HTTP tipados contra el backend | Estado, render |
| `hooks/` | `useQuery`/`useMutation`, estado derivado | JSX, llamadas `fetch` crudas |
| `components/` | Render puro, props in / eventos out | Fetching, estado de servidor |
| `app/` | Rutas, layout, composición | Lógica de negocio |

## Tiempo real

- El dashboard refresca con `refetchInterval` de **2000 ms** sobre `GET /dashboard`
  (endpoint agregado). No abrir WebSockets ni SSE en v1 — ver `docs/adr/0006-realtime-polling.md`.
- Usar `placeholderData: keepPreviousData` para evitar parpadeo entre refetches.
- Mostrar SIEMPRE un indicador de "última actualización" para que el gerente confíe en el dato.

## UX obligatoria (el gerente NO es técnico)

- Cero jerga técnica en la UI: "Comprando en la plaza", no "SQS retry 2/3".
- El botón de pedido debe ser **optimista y a prueba de doble clic**: deshabilitar durante
  el envío, y enviar `Idempotency-Key` (UUID v4) en el header.
- Todo estado de un plato debe tener color + ícono + texto (no solo color: accesibilidad).
- Estados vacíos explicados ("Aún no hay pedidos. Presiona *Pedir platos* para comenzar").
- Toda la copy de la interfaz en **español**.

## Convenciones de archivos

| Artefacto | Convención | Ejemplo |
|-----------|-----------|---------|
| Ruta | `app/<segmento>/page.tsx` | `app/dashboard/page.tsx` |
| Componente | `components/<Nombre>.tsx` | `components/InventoryGrid.tsx` |
| Hook | `hooks/use-<nombre>.ts` | `hooks/use-dashboard.ts` |
| Cliente API | `lib/api/<recurso>.ts` | `lib/api/orders.ts` |

- Variables de entorno públicas con prefijo `NEXT_PUBLIC_`
- Nunca hardcodear la URL del backend: `NEXT_PUBLIC_API_URL`

## Anti-patrones prohibidos

- `fetch` o `axios` dentro de un componente
- `useEffect` para fetching (usar TanStack Query)
- Estado de servidor duplicado en `useState`
- Claves de API o secretos en el bundle del cliente
- Tipos duplicados a mano: importar de `@restaurant/contracts`
