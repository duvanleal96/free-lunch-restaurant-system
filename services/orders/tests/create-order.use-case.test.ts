import {
  FixedClock,
  InMemoryEventBus,
  InMemoryIdempotencyStore,
  SequentialIdGenerator,
} from '@restaurant/platform/testing';
import type { EventBus } from '@restaurant/platform';
import { describe, expect, it } from 'vitest';
import { CreateOrderUseCase } from '../src/application/create-order.use-case.js';
import {
  InvalidQuantityError,
  MissingIdempotencyKeyError,
  OrderInProgressError,
} from '../src/domain/errors.js';
import { InMemoryOrderRepository, silentLogger } from './support.js';

const build = (bus: EventBus = new InMemoryEventBus()) => {
  const orders = new InMemoryOrderRepository();
  const idempotency = new InMemoryIdempotencyStore();
  const memoryBus = bus instanceof InMemoryEventBus ? bus : new InMemoryEventBus();
  const useCase = new CreateOrderUseCase(
    orders,
    idempotency,
    bus,
    new FixedClock('2026-01-01T00:00:00.000Z'),
    new SequentialIdGenerator('bbbbbbbb'),
    silentLogger,
  );
  return { orders, idempotency, bus: memoryBus, useCase };
};

describe('CreateOrderUseCase', () => {
  describe('happy path (CRITERIO-1.1)', () => {
    it('creates a PENDING order with the requested quantity', async () => {
      // GIVEN el gerente pide 50 platos
      const { useCase } = build();

      // WHEN envía el pedido con su Idempotency-Key
      const result = await useCase.execute({ quantity: 50, idempotencyKey: 'key-1' });

      // THEN recibe un pedido PENDING de 50 platos
      expect(result.order).toMatchObject({ quantity: 50, status: 'PENDING', deliveredCount: 0 });
    });

    it('flags the order as newly created so the API answers 202', async () => {
      // GIVEN una clave nueva
      const { useCase } = build();

      // WHEN se crea el pedido
      const result = await useCase.execute({ quantity: 50, idempotencyKey: 'key-1' });

      // THEN created = true
      expect(result.created).toBe(true);
    });

    it('publishes OrderPlaced with MessageGroupId = orderId', async () => {
      // GIVEN una clave nueva
      const { useCase, bus } = build();

      // WHEN se crea el pedido
      const result = await useCase.execute({ quantity: 50, idempotencyKey: 'key-1' });

      // THEN OrderPlaced se agrupa por el orderId del pedido
      expect(bus.ofType('OrderPlaced').map((m) => m.groupId)).toEqual([result.order.orderId]);
    });

    it('puts the quantity in the OrderPlaced payload', async () => {
      // GIVEN un pedido de 50
      const { useCase, bus } = build();

      // WHEN se crea
      await useCase.execute({ quantity: 50, idempotencyKey: 'key-1' });

      // THEN el evento lleva quantity = 50
      expect((bus.ofType('OrderPlaced')[0]?.envelope.payload as { quantity: number }).quantity).toBe(50);
    });

    it('persists the order', async () => {
      // GIVEN una clave nueva
      const { useCase, orders } = build();

      // WHEN se crea
      await useCase.execute({ quantity: 5, idempotencyKey: 'key-1' });

      // THEN hay un pedido guardado
      expect(orders.orders.size).toBe(1);
    });

    it.each([1, 500])('accepts the boundary quantity %i', async (quantity) => {
      // GIVEN una cantidad en el límite del rango
      const { useCase } = build();

      // WHEN se crea el pedido
      const result = await useCase.execute({ quantity, idempotencyKey: 'key-1' });

      // THEN se acepta
      expect(result.order.quantity).toBe(quantity);
    });
  });

  describe('invalid quantity (CRITERIO-1.2)', () => {
    const invalid: unknown[] = [0, -1, 2.5, 501, 1000, '50', 'cincuenta', null, undefined, NaN];

    it.each(invalid)('create order rejects quantity out of range: %j', async (quantity) => {
      // GIVEN una cantidad fuera de rango, no entera o de tipo incorrecto
      const { useCase } = build();

      // WHEN el gerente envía el pedido
      const attempt = useCase.execute({ quantity, idempotencyKey: 'key-1' });

      // THEN se rechaza con INVALID_QUANTITY
      await expect(attempt).rejects.toBeInstanceOf(InvalidQuantityError);
    });

    it('does not create any order when the quantity is invalid', async () => {
      // GIVEN una cantidad inválida
      const { useCase, orders } = build();
      await useCase.execute({ quantity: 0, idempotencyKey: 'key-1' }).catch(() => undefined);

      // WHEN se revisa el repositorio
      const stored = orders.orders.size;

      // THEN no existe ninguna orden
      expect(stored).toBe(0);
    });

    it('does not publish any event when the quantity is invalid', async () => {
      // GIVEN una cantidad inválida
      const { useCase, bus } = build();
      await useCase.execute({ quantity: 501, idempotencyKey: 'key-1' }).catch(() => undefined);

      // WHEN se revisa el bus
      const published = bus.published.length;

      // THEN no se publicó nada
      expect(published).toBe(0);
    });

    it('does not burn the idempotency key on an invalid request', async () => {
      // GIVEN un primer intento inválido con la clave K
      const { useCase } = build();
      await useCase.execute({ quantity: 0, idempotencyKey: 'key-1' }).catch(() => undefined);

      // WHEN el gerente corrige la cantidad y reenvía con la MISMA clave
      const result = await useCase.execute({ quantity: 10, idempotencyKey: 'key-1' });

      // THEN se crea el pedido (no se devolvió un duplicado inexistente)
      expect(result.created).toBe(true);
    });
  });

  describe('missing Idempotency-Key', () => {
    it.each([undefined, '', '   '])('rejects the key %j', async (idempotencyKey) => {
      // GIVEN una petición sin clave utilizable
      const { useCase } = build();

      // WHEN se envía
      const attempt = useCase.execute({ quantity: 5, idempotencyKey });

      // THEN se rechaza con MISSING_IDEMPOTENCY_KEY
      await expect(attempt).rejects.toBeInstanceOf(MissingIdempotencyKeyError);
    });
  });

  describe('double click (CRITERIO-1.3)', () => {
    it('same idempotency key returns the same orderId', async () => {
      // GIVEN el gerente hace doble clic con la misma Idempotency-Key
      const { useCase } = build();
      const first = await useCase.execute({ quantity: 50, idempotencyKey: 'double-click' });

      // WHEN llega la segunda petición
      const second = await useCase.execute({ quantity: 50, idempotencyKey: 'double-click' });

      // THEN ambas respuestas llevan el mismo orderId
      expect(second.order.orderId).toBe(first.order.orderId);
    });

    it('answers the second request as not created so the API returns 200 instead of 202', async () => {
      // GIVEN una primera petición ya procesada
      const { useCase } = build();
      await useCase.execute({ quantity: 50, idempotencyKey: 'double-click' });

      // WHEN llega la segunda
      const second = await useCase.execute({ quantity: 50, idempotencyKey: 'double-click' });

      // THEN created = false
      expect(second.created).toBe(false);
    });

    it('creates only one order for two clicks', async () => {
      // GIVEN dos peticiones con la misma clave
      const { useCase, orders } = build();

      // WHEN llegan
      await useCase.execute({ quantity: 50, idempotencyKey: 'double-click' });
      await useCase.execute({ quantity: 50, idempotencyKey: 'double-click' });

      // THEN solo existe UNA orden
      expect(orders.orders.size).toBe(1);
    });

    it('publishes OrderPlaced only once for two clicks', async () => {
      // GIVEN dos peticiones con la misma clave
      const { useCase, bus } = build();

      // WHEN llegan
      await useCase.execute({ quantity: 50, idempotencyKey: 'double-click' });
      await useCase.execute({ quantity: 50, idempotencyKey: 'double-click' });

      // THEN solo hay un OrderPlaced
      expect(bus.ofType('OrderPlaced')).toHaveLength(1);
    });

    it('two truly simultaneous clicks still create a single order', async () => {
      // GIVEN dos peticiones lanzadas a la vez con la misma clave
      const { useCase, orders } = build();

      // WHEN se resuelven en paralelo
      await Promise.all([
        useCase.execute({ quantity: 50, idempotencyKey: 'race' }),
        useCase.execute({ quantity: 50, idempotencyKey: 'race' }),
      ]);

      // THEN gana una sola (el claim es una escritura condicional, no un SELECT previo)
      expect(orders.orders.size).toBe(1);
    });

    it('different keys create different orders', async () => {
      // GIVEN dos pedidos legítimos distintos
      const { useCase, orders } = build();

      // WHEN se envían con claves distintas
      await useCase.execute({ quantity: 5, idempotencyKey: 'a' });
      await useCase.execute({ quantity: 5, idempotencyKey: 'b' });

      // THEN existen dos órdenes
      expect(orders.orders.size).toBe(2);
    });

    /**
     * Antes, ante una clave ajena cuyo pedido no era visible, se liberaba esa clave y se
     * creaba un pedido nuevo. Eso resolvía el caso raro (una petición que muere a medias)
     * a costa de romper el caso frecuente: dos peticiones simultáneas producían un
     * DUPLICADO, justo bajo la concurrencia que la idempotencia dice proteger.
     *
     * Ahora se responde 409 y el cliente reintenta. El huérfano real solo ocurre si la
     * Lambda muere entre el `create` y el `publish` —el camino normal de fallo ya libera
     * su propia clave— y el TTL de la tabla de idempotencia lo limpia.
     */
    it('answers a retryable error instead of duplicating when the key is held by another request', async () => {
      // GIVEN una clave ya reclamada por otra petición cuyo pedido no es visible
      const { useCase, idempotency, orders } = build();
      await idempotency.claim('order-request#orphan', 'ghost-order');

      // WHEN llega una petición con esa misma clave
      const attempt = useCase.execute({ quantity: 5, idempotencyKey: 'orphan' });

      // THEN no se crea NADA: duplicar es peor que pedir un reintento
      await expect(attempt).rejects.toBeInstanceOf(OrderInProgressError);
      expect(orders.orders.size).toBe(0);
    });
  });

  describe('failures while creating', () => {
    it('releases the idempotency key when publishing fails so the manager can retry', async () => {
      // GIVEN un bus que falla en el primer intento y funciona en el segundo
      let failNext = true;
      const memory = new InMemoryEventBus();
      const flaky: EventBus = {
        publish: async (message) => {
          if (failNext) {
            failNext = false;
            throw new Error('sns down');
          }
          await memory.publish(message);
        },
        publishAll: (messages) => memory.publishAll(messages),
      };
      const { useCase } = build(flaky);
      await useCase.execute({ quantity: 5, idempotencyKey: 'retry' }).catch(() => undefined);

      // WHEN reintenta con la misma clave
      const result = await useCase.execute({ quantity: 5, idempotencyKey: 'retry' });

      // THEN el reintento crea el pedido
      expect(result.created).toBe(true);
    });

    // HALLAZGO (ver informe): `create` y `publish` no son atómicos. Si publicar falla, el
    // pedido ya está guardado como PENDING pero nadie lo procesará jamás, y el reintento del
    // gerente (clave liberada) crea OTRO pedido: queda un pedido fantasma en el dashboard.
    it('a failed publish leaves no orphan order behind', async () => {
      // GIVEN un bus caído
      const broken: EventBus = {
        publish: () => Promise.reject(new Error('sns down')),
        publishAll: () => Promise.resolve(),
      };
      const { useCase, orders } = build(broken);
      await useCase.execute({ quantity: 5, idempotencyKey: 'k' }).catch(() => undefined);

      // WHEN se revisa el repositorio
      const stored = orders.orders.size;

      // THEN no debería quedar un pedido PENDING sin evento
      expect(stored).toBe(0);
    });

    it('propagates the publishing error to the caller', async () => {
      // GIVEN un bus caído
      const broken: EventBus = {
        publish: () => Promise.reject(new Error('sns down')),
        publishAll: () => Promise.resolve(),
      };
      const { useCase } = build(broken);

      // WHEN se intenta crear el pedido
      const attempt = useCase.execute({ quantity: 5, idempotencyKey: 'k' });

      // THEN el error no se traga
      await expect(attempt).rejects.toThrow('sns down');
    });
  });
});
