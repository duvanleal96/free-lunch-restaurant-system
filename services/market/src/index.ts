// Superficie pública para los tests de Fase 3 (sin efectos de arranque).
export * from './domain/errors.js';
export * from './domain/purchase.entity.js';
export type * from './domain/ports/market-gateway.port.js';
export type * from './domain/ports/purchase-repository.port.js';
export type * from './domain/ports/inventory-reader.port.js';
export * from './application/purchase-shortfall.use-case.js';
export { AlegraMarketGateway } from './infrastructure/market/alegra-market.gateway.js';
export { FakeMarketGateway, type FakeMarketScript } from './infrastructure/market/fake-market.gateway.js';
export { InMemoryPurchaseRepository } from './infrastructure/persistence/dynamo-purchase.repository.js';
export { InMemoryInventoryReader } from './infrastructure/persistence/dynamo-inventory-reader.js';
