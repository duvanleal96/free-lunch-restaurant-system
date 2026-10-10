import { describe, expect, it } from 'vitest';
import { MarketCircuitOpenError, MarketUnavailableError } from '../src/domain/errors.js';
import { deriveStatus, Purchase } from '../src/domain/purchase.entity.js';

const draft = {
  purchaseId: 'p-1',
  ingredient: 'tomato' as const,
  quantityRequested: 2,
  attempt: 1,
  latencyMs: 420,
  dishId: 'dish-1',
  createdAt: '2026-01-01T00:00:00.000Z',
};

describe('deriveStatus (RN-08)', () => {
  it.each([
    [4, 'SUCCESS'],
    [1, 'SUCCESS'],
    [0, 'NOT_AVAILABLE'],
  ])('quantitySold %i is %s', (quantitySold, expected) => {
    // GIVEN la cantidad vendida por la plaza
    // WHEN se deriva el estado
    const status = deriveStatus(quantitySold);

    // THEN zero significa "no disponible", no un fallo del sistema
    expect(status).toBe(expected);
  });
});

describe('Purchase', () => {
  it('completed derives its status from the quantity sold', () => {
    // GIVEN una compra que devolvió 0
    // WHEN se construye
    const purchase = Purchase.completed({ ...draft, quantitySold: 0 });

    // THEN es NOT_AVAILABLE
    expect(purchase.status).toBe('NOT_AVAILABLE');
  });

  it('upstreamError records zero units and the UPSTREAM_ERROR status', () => {
    // GIVEN un fallo de transporte
    // WHEN se construye
    const purchase = Purchase.upstreamError(draft);

    // THEN queda con status UPSTREAM_ERROR y 0 unidades
    expect([purchase.status, purchase.quantitySold]).toEqual(['UPSTREAM_ERROR', 0]);
  });

  it('exposes its id', () => {
    // GIVEN una compra
    // WHEN se lee su id
    const id = Purchase.completed({ ...draft, quantitySold: 4 }).purchaseId;

    // THEN es el del borrador
    expect(id).toBe('p-1');
  });

  it('toResponse hides the internal dishId', () => {
    // GIVEN una compra asociada a un plato
    const purchase = Purchase.completed({ ...draft, quantitySold: 4 });

    // WHEN se convierte a respuesta de API
    const response = purchase.toResponse();

    // THEN no incluye dishId
    expect(Object.keys(response)).not.toContain('dishId');
  });
});

describe('market errors', () => {
  it('MarketUnavailableError carries the ingredient and the attempts', () => {
    // GIVEN un fallo tras 3 intentos
    const error = new MarketUnavailableError('tomato', 3, 'timeout');

    // WHEN se inspecciona
    const summary = { code: error.code, attempts: error.attempts, ingredient: error.ingredient };

    // THEN expone código estable y contexto
    expect(summary).toEqual({ code: 'MARKET_UNAVAILABLE', attempts: 3, ingredient: 'tomato' });
  });

  it('MarketCircuitOpenError has its own code, distinct from a transport failure', () => {
    // GIVEN un circuito abierto
    const error = new MarketCircuitOpenError('tomato');

    // WHEN se lee su código
    const code = error.code;

    // THEN es MARKET_CIRCUIT_OPEN
    expect(code).toBe('MARKET_CIRCUIT_OPEN');
  });
});
