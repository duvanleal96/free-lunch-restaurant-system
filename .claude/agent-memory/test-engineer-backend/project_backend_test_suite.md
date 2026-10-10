---
name: project-backend-test-suite
description: Layout, conventions and known-bug markers of the Fase 3 backend Vitest suite (free-lunch-restaurant-system)
metadata:
  type: project
---

Backend tests live in `<pkg>/tests/` (NOT in `src/`, so tsc/build ignore them), root `vitest.config.ts` aliases `@restaurant/platform(/testing)` and `@restaurant/contracts` to `src/` and scopes coverage to domain+application (+platform resilience/http/sqs-consumer).

**Why:** the test agent has no shell in some runs (could not execute `pnpm test`); suite was written statically and must be verified by whoever can run it.

**How to apply:**
- Consumers (`*.consumer.ts`) build a real composition root at import: test them with `vi.hoisted` + `vi.mock('../src/infrastructure/composition.js')` and populate idempotency/retryScheduler/logger BEFORE the dynamic `import()` of the handler (they are captured at module load).
- Known bugs are pinned with `it.fails` (remove `.fails` once fixed): market single-flight compares stock against `missing.quantity` (double subtraction, `services/market/tests/shortfall-flow.test.ts`); Alegra gateway does not retry timeouts/network errors (`alegra-market.gateway.test.ts`); orders leaves an orphan order when publish fails (`create-order.use-case.test.ts`).
- In-memory inventory cannot model DynamoDB `TransactionConflict`; real repo rethrows it raw (characterised in `dynamo-inventory.repository.test.ts`).
