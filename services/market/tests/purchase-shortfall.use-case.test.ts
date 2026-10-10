import { describe, expect, it } from 'vitest';
import { MarketCircuitOpenError } from '../src/domain/errors.js';
import type { MarketGateway } from '../src/domain/ports/market-gateway.port.js';
import { fakeMarket, marketHarness, shortageInput } from './support.js';

describe('PurchaseShortfallUseCase', () => {
  describe('50 shortages for the same ingredient (CRITERIO-2.7)', () => {
    /**
     * La cola FIFO con MessageGroupId = ingredient entrega un mensaje en vuelo por
     * ingrediente: se emula procesando los 50 mensajes UNO DETRÁS DE OTRO y aplicando al
     * stock cada compra antes de que llegue el siguiente.
     */
    const processFiftyShortages = async () => {
      const gateway = fakeMarket([{ kind: 'sell', quantity: 4 }]);
      const h = marketHarness({ gateway, stock: { tomato: 0 } });
      const outcomes = [];
      for (let index = 0; index < 50; index += 1) {
        outcomes.push(
          await h.useCase.execute(shortageInput({ dishId: `dish-${index}`, needed: 1 })),
        );
        h.reader.syncFrom(h.bus);
      }
      return { gateway, outcomes, ...h };
    };

    it('50 shortages for same ingredient coalesce into minimal purchases', async () => {
      // GIVEN 50 eventos IngredientsShortage de tomato con el stock en 0
      // WHEN el market los procesa en orden, releyendo el stock antes de cada compra
      const { gateway } = await processFiftyShortages();

      // THEN la plaza recibe UNA sola llamada, no 50
      expect(gateway.calls).toEqual(['tomato']);
    });

    it('discards the 49 shortages that a previous purchase already covered', async () => {
      // GIVEN el mismo escenario
      // WHEN se procesan los 50 mensajes
      const { outcomes } = await processFiftyShortages();

      // THEN 49 se descartan como already_covered
      expect(outcomes.filter((outcome) => outcome.kind === 'already_covered')).toHaveLength(49);
    });

    it('publishes a single IngredientsPurchased for the whole herd', async () => {
      // GIVEN el mismo escenario
      // WHEN se procesan los 50 mensajes
      const { bus } = await processFiftyShortages();

      // THEN solo hay una reposición en el bus
      expect(bus.ofType('IngredientsPurchased')).toHaveLength(1);
    });

    it('records only the purchase that actually called the market', async () => {
      // GIVEN el mismo escenario
      // WHEN se procesan los 50 mensajes
      const { purchases } = await processFiftyShortages();

      // THEN el historial tiene una sola compra (los descartes no llaman a la plaza)
      expect(purchases.records).toHaveLength(1);
    });

    it('buys again once the previously bought stock has been consumed', async () => {
      // GIVEN los 50 mensajes procesados y las 4 unidades compradas ya consumidas
      const { gateway, reader, useCase } = await processFiftyShortages();
      reader.consume('tomato', 4);

      // WHEN llega un nuevo faltante
      await useCase.execute(shortageInput({ dishId: 'dish-late', needed: 1 }));

      // THEN "mínimo" no significa "nunca más": se vuelve a comprar
      expect(gateway.calls).toEqual(['tomato', 'tomato']);
    });
  });

  describe('purchase results', () => {
    it('publishes IngredientsPurchased with the quantity the market sold, grouped by ingredient', async () => {
      // GIVEN una plaza que vende 4 unidades
      const h = marketHarness({ gateway: fakeMarket([{ kind: 'sell', quantity: 4 }]) });

      // WHEN se compra tomato
      await h.useCase.execute(shortageInput());

      // THEN el evento lleva quantity = 4 y MessageGroupId = tomato
      expect(
        h.bus.ofType('IngredientsPurchased').map((m) => [m.groupId, (m.envelope.payload as { quantity: number }).quantity]),
      ).toEqual([['tomato', 4]]);
    });

    it('returns purchased with the quantity sold', async () => {
      // GIVEN una plaza que vende 4 unidades
      const h = marketHarness({ gateway: fakeMarket([{ kind: 'sell', quantity: 4 }]) });

      // WHEN se compra
      const outcome = await h.useCase.execute(shortageInput());

      // THEN el resultado es purchased ×4
      expect(outcome).toEqual({ kind: 'purchased', quantity: 4 });
    });

    it('records a successful purchase with the latency reported by the market', async () => {
      // GIVEN una plaza con latencia de 420 ms
      const h = marketHarness({ gateway: fakeMarket([{ kind: 'sell', quantity: 4 }]) });

      // WHEN se compra
      await h.useCase.execute(shortageInput());

      // THEN queda registrada como SUCCESS con esa latencia
      expect(h.purchases.records.map((p) => [p.status, p.latencyMs])).toEqual([['SUCCESS', 420]]);
    });

    it('requests only the shortfall from the stock it just re-read (RN-07)', async () => {
      // GIVEN 1 unidad en bodega y 3 necesarias
      const h = marketHarness({
        gateway: fakeMarket([{ kind: 'sell', quantity: 5 }]),
        stock: { tomato: 1 },
      });

      // WHEN se compra
      await h.useCase.execute(shortageInput({ needed: 3 }));

      // THEN quantityRequested es 2, no 3
      expect(h.purchases.records[0]?.quantityRequested).toBe(2);
    });

    it('does not call the market when the stock already covers the need', async () => {
      // GIVEN stock suficiente
      const gateway = fakeMarket();
      const h = marketHarness({ gateway, stock: { tomato: 5 } });

      // WHEN llega el faltante
      const outcome = await h.useCase.execute(shortageInput({ needed: 2 }));

      // THEN se descarta sin llamar a la plaza
      expect({ outcome: outcome.kind, calls: gateway.calls.length }).toEqual({
        outcome: 'already_covered',
        calls: 0,
      });
    });

    it('treats a stock exactly equal to the need as covered', async () => {
      // GIVEN stock igual a lo necesitado
      const gateway = fakeMarket();
      const h = marketHarness({ gateway, stock: { tomato: 2 } });

      // WHEN llega el faltante
      const outcome = await h.useCase.execute(shortageInput({ needed: 2 }));

      // THEN ya está cubierto
      expect(outcome.kind).toBe('already_covered');
    });
  });

  describe('quantitySold = 0 (CRITERIO-2.3, RN-08, RN-09)', () => {
    it('reports not_available instead of throwing', async () => {
      // GIVEN una plaza sin existencias
      const h = marketHarness({ gateway: fakeMarket([{ kind: 'unavailable' }]) });

      // WHEN se intenta comprar
      const outcome = await h.useCase.execute(shortageInput());

      // THEN es una respuesta de negocio
      expect(outcome).toEqual({ kind: 'not_available' });
    });

    it('records the attempt as NOT_AVAILABLE', async () => {
      // GIVEN una plaza sin existencias
      const h = marketHarness({ gateway: fakeMarket([{ kind: 'unavailable' }]) });

      // WHEN se intenta comprar
      await h.useCase.execute(shortageInput());

      // THEN la compra queda en el historial con quantitySold 0
      expect(h.purchases.records.map((p) => [p.status, p.quantitySold])).toEqual([
        ['NOT_AVAILABLE', 0],
      ]);
    });

    it('publishes PurchaseFailed with reason NOT_AVAILABLE and no restock', async () => {
      // GIVEN una plaza sin existencias
      const h = marketHarness({ gateway: fakeMarket([{ kind: 'unavailable' }]) });

      // WHEN se intenta comprar
      await h.useCase.execute(shortageInput());

      // THEN no hay reposición y sí un PurchaseFailed
      expect({
        purchased: h.bus.ofType('IngredientsPurchased').length,
        failedReasons: h.bus
          .ofType('PurchaseFailed')
          .map((m) => (m.envelope.payload as { reason: string }).reason),
      }).toEqual({ purchased: 0, failedReasons: ['NOT_AVAILABLE'] });
    });

    it('keeps answering not_available through a sustained outage without ever throwing', async () => {
      // GIVEN una plaza que responde quantitySold 0 diez veces seguidas
      const gateway = fakeMarket([{ kind: 'unavailable' }]);
      const h = marketHarness({ gateway });
      const outcomes = [];

      // WHEN llegan diez reintentos del mismo faltante
      for (let attempt = 1; attempt <= 10; attempt += 1) {
        outcomes.push(await h.useCase.execute(shortageInput({ attempt })));
      }

      // THEN todos son not_available: el sistema no se bloquea ni se rinde
      expect(outcomes.every((outcome) => outcome.kind === 'not_available')).toBe(true);
    });

    it('registers every failed attempt in the history (RN-09)', async () => {
      // GIVEN una plaza que responde quantitySold 0 diez veces seguidas
      const h = marketHarness({ gateway: fakeMarket([{ kind: 'unavailable' }]) });

      // WHEN llegan diez reintentos
      for (let attempt = 1; attempt <= 10; attempt += 1) {
        await h.useCase.execute(shortageInput({ attempt }));
      }

      // THEN hay diez compras NOT_AVAILABLE registradas
      expect(h.purchases.records.filter((p) => p.status === 'NOT_AVAILABLE')).toHaveLength(10);
    });

    it('recovers as soon as the market has stock again', async () => {
      // GIVEN una plaza que falla dos veces y luego vende
      const h = marketHarness({
        gateway: fakeMarket([{ kind: 'unavailable' }, { kind: 'unavailable' }, { kind: 'sell', quantity: 4 }]),
      });
      await h.useCase.execute(shortageInput({ attempt: 1 }));
      await h.useCase.execute(shortageInput({ attempt: 2 }));

      // WHEN llega el tercer intento
      const outcome = await h.useCase.execute(shortageInput({ attempt: 3 }));

      // THEN se compra con normalidad
      expect(outcome).toEqual({ kind: 'purchased', quantity: 4 });
    });
  });

  describe('transport failures (CRITERIO-2.4)', () => {
    it('reports upstream_error when the market is unreachable', async () => {
      // GIVEN una plaza caída
      const h = marketHarness({ gateway: fakeMarket([{ kind: 'error' }]) });

      // WHEN se intenta comprar
      const outcome = await h.useCase.execute(shortageInput());

      // THEN el resultado es upstream_error
      expect(outcome).toEqual({ kind: 'upstream_error' });
    });

    it('records the failed attempt as UPSTREAM_ERROR with zero units', async () => {
      // GIVEN una plaza caída
      const h = marketHarness({ gateway: fakeMarket([{ kind: 'error' }]) });

      // WHEN se intenta comprar
      await h.useCase.execute(shortageInput());

      // THEN queda registrada
      expect(h.purchases.records.map((p) => [p.status, p.quantitySold])).toEqual([
        ['UPSTREAM_ERROR', 0],
      ]);
    });

    it('publishes PurchaseFailed with reason UPSTREAM_ERROR', async () => {
      // GIVEN una plaza caída
      const h = marketHarness({ gateway: fakeMarket([{ kind: 'error' }]) });

      // WHEN se intenta comprar
      await h.useCase.execute(shortageInput());

      // THEN el motivo viaja en el evento
      expect(
        h.bus.ofType('PurchaseFailed').map((m) => (m.envelope.payload as { reason: string }).reason),
      ).toEqual(['UPSTREAM_ERROR']);
    });

    it('returns circuit_open without recording a purchase when the breaker is open', async () => {
      // GIVEN un gateway cuyo circuito está abierto
      const open: MarketGateway = {
        buy: () => Promise.reject(new MarketCircuitOpenError('tomato')),
      };
      const h = marketHarness({ gateway: open });

      // WHEN se intenta comprar
      const outcome = await h.useCase.execute(shortageInput());

      // THEN no se llamó a la plaza: ni compra registrada ni evento
      expect({ outcome: outcome.kind, records: h.purchases.records.length, events: h.bus.published.length }).toEqual({
        outcome: 'circuit_open',
        records: 0,
        events: 0,
      });
    });

    it('lets unexpected errors escape so the message is retried', async () => {
      // GIVEN un gateway que lanza un error inesperado
      const broken: MarketGateway = { buy: () => Promise.reject(new Error('bug')) };
      const h = marketHarness({ gateway: broken });

      // WHEN se intenta comprar
      const attempt = h.useCase.execute(shortageInput());

      // THEN el error se propaga
      await expect(attempt).rejects.toThrow('bug');
    });
  });
});
