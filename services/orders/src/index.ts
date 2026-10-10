// Superficie pública del paquete para los tests de Fase 3: dominio y casos de uso.
// Los entrypoints Lambda NO se exportan aquí: importarlos construiría el composition
// root (y exigiría variables de entorno) con solo tocar el paquete.
export * from './domain/errors.js';
export * from './domain/order.entity.js';
export * from './domain/dashboard.js';
export type * from './domain/ports/order-repository.port.js';
export type * from './domain/ports/read-models.port.js';
export * from './application/create-order.use-case.js';
export * from './application/get-dashboard.use-case.js';
export * from './application/get-order.use-case.js';
export * from './application/list-orders.use-case.js';
export * from './application/record-dish-outcome.use-case.js';
export * from './application/reset-demo.use-case.js';
