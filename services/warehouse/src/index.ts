// Superficie pública para los tests de Fase 3 (sin efectos de arranque).
export * from './domain/errors.js';
export * from './domain/inventory.js';
export type * from './domain/ports/inventory-repository.port.js';
export * from './application/reserve-ingredients.use-case.js';
export * from './application/restock-ingredient.use-case.js';
export * from './application/compensate-dish.use-case.js';
export * from './application/seed-inventory.use-case.js';
export { InMemoryInventoryRepository } from './infrastructure/persistence/in-memory-inventory.repository.js';
