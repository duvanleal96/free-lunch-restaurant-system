---
name: web-test-setup
description: How the web/ frontend test suite is wired (Vitest+RTL+jsdom), constraints of this agent, and the known useDashboard retry bug
metadata:
  type: project
---

Frontend lives in `web/` (not `frontend/src`). Tests in `web/__tests__/{components,hooks,pages}`, shared fixtures in `web/__tests__/test-utils.tsx`, config in `web/vitest.config.mts` + `web/vitest.setup.ts`.

- tsconfig uses `jsx: preserve`, so vitest config sets `esbuild.jsx = 'automatic'`; aliases `@/` and `@restaurant/contracts` (-> packages/contracts/src) are duplicated there.
- Fake timers + RTL `waitFor` hang under vitest (no `jest` global): use `advance(ms)` helper (act + advanceTimersByTimeAsync) and sync queries.
- This agent had NO Bash tool on 2026-10-09: tests were written but never executed, deps never installed.
- Known bug marked with `it.fails`: `useDashboard` has `retry: true` (infinite) so query never reaches `error`; `isShowingStaleData` and ConnectionNotice never show. Remove `it.fails` when fixed.

**Why:** future runs should verify the suite actually passes before trusting it.
**How to apply:** first step next time is `pnpm --filter web test` if a shell is available.
