import type { DishCreated, IngredientsReserved } from '@restaurant/contracts';
import { RECIPES } from '@restaurant/contracts';
import { FixedClock, InMemoryEventBus, SequentialIdGenerator } from '@restaurant/platform/testing';
import { describe, expect, it } from 'vitest';
import { ReserveIngredientsUseCase } from '../../warehouse/src/application/reserve-ingredients.use-case.js';
import { InMemoryInventoryRepository } from '../../warehouse/src/infrastructure/persistence/in-memory-inventory.repository.js';
import { CreateDishesUseCase } from '../src/application/create-dishes.use-case.js';
import { DeliverDishUseCase } from '../src/application/deliver-dish.use-case.js';
import { MarkDishPurchasingUseCase } from '../src/application/mark-dish-purchasing.use-case.js';
import { DeterministicDishIdFactory } from '../src/infrastructure/recipes/deterministic-dish-id.adapter.js';
import { ScriptedRecipeSelector } from '../src/infrastructure/recipes/random-recipe-selector.adapter.js';
import { InMemoryDishRepository, silentLogger, snapshot } from './support.js';

const clock = () => new FixedClock('2026-01-01T00:00:00.000Z');

const buildDeliver = (dishes: InMemoryDishRepository) => {
  const bus = new InMemoryEventBus();
  const useCase = new DeliverDishUseCase(
    dishes,
    bus,
    clock(),
    new SequentialIdGenerator('88888888'),
    silentLogger,
  );
  return { bus, useCase };
};

const deliverInput = { dishId: 'dish-1', orderId: 'order-1', causationId: 'reserved-event' };

describe('DeliverDishUseCase', () => {
  it('dish is delivered when stock suffices', async () => {
    // GIVEN un pedido de 1 hamburguesa y una bodega con 5 unidades de cada ingrediente
    const dishes = new InMemoryDishRepository();
    const kitchenBus = new InMemoryEventBus();
    const burger = RECIPES.find((recipe) => recipe.recipeId === 'classic-burger');
    await new CreateDishesUseCase(
      dishes,
      new ScriptedRecipeSelector([burger!]),
      new DeterministicDishIdFactory(),
      kitchenBus,
      clock(),
      new SequentialIdGenerator('99999999'),
      silentLogger,
    ).execute({
      orderId: 'order-1',
      quantity: 1,
      requestedAt: '2026-01-01T00:00:00.000Z',
      causationId: 'order-placed-event',
    });
    const warehouse = new InMemoryInventoryRepository({
      meat: 5,
      cheese: 5,
      lettuce: 5,
      tomato: 5,
      ketchup: 5,
    });
    const warehouseBus = new InMemoryEventBus();
    const reserve = new ReserveIngredientsUseCase(
      warehouse,
      warehouseBus,
      clock(),
      new SequentialIdGenerator('aaaaaaaa'),
      silentLogger,
    );
    const dishCreated = kitchenBus.ofType('DishCreated')[0]?.envelope.payload as DishCreated;

    // WHEN la bodega reserva y la cocina recibe IngredientsReserved
    await reserve.execute({ dish: dishCreated, causationId: 'dish-created-event', attempt: 1 });
    const reserved = warehouseBus.ofType('IngredientsReserved')[0]?.envelope
      .payload as IngredientsReserved;
    await buildDeliver(dishes).useCase.execute({
      dishId: reserved.dishId,
      orderId: reserved.orderId,
      causationId: 'reserved-event',
    });

    // THEN el plato queda DELIVERED
    expect(dishes.statusOf(dishCreated.dishId)).toBe('DELIVERED');
  });

  it('moves a waiting dish through PREPARING to DELIVERED and stamps the delivery time', async () => {
    // GIVEN un plato esperando ingredientes
    const dishes = new InMemoryDishRepository();
    await dishes.createMany([snapshot()]);
    const { useCase } = buildDeliver(dishes);

    // WHEN llega IngredientsReserved
    await useCase.execute(deliverInput);

    // THEN está entregado con su deliveredAt
    expect(dishes.dishes.get('dish-1')).toMatchObject({
      status: 'DELIVERED',
      deliveredAt: '2026-01-01T00:00:00.000Z',
    });
  });

  it('publishes DishDelivered grouped by dishId so the order counters do not serialise', async () => {
    // GIVEN un plato esperando ingredientes
    const dishes = new InMemoryDishRepository();
    await dishes.createMany([snapshot()]);
    const { bus, useCase } = buildDeliver(dishes);

    // WHEN se entrega
    await useCase.execute(deliverInput);

    // THEN DishDelivered lleva MessageGroupId = orderId
    expect(bus.ofType('DishDelivered').map((m) => m.groupId)).toEqual(['dish-1']);
  });

  it('returns true when the dish was delivered by this call', async () => {
    // GIVEN un plato esperando ingredientes
    const dishes = new InMemoryDishRepository();
    await dishes.createMany([snapshot()]);
    const { useCase } = buildDeliver(dishes);

    // WHEN se entrega
    const delivered = await useCase.execute(deliverInput);

    // THEN devuelve true
    expect(delivered).toBe(true);
  });

  it('delivers a dish that was waiting on a purchase', async () => {
    // GIVEN un plato en PURCHASING (esperando a la plaza)
    const dishes = new InMemoryDishRepository();
    await dishes.createMany([snapshot({ status: 'PURCHASING' })]);
    const { useCase } = buildDeliver(dishes);

    // WHEN la bodega confirma la reserva
    await useCase.execute(deliverInput);

    // THEN se entrega igual
    expect(dishes.statusOf('dish-1')).toBe('DELIVERED');
  });

  it('a redelivered IngredientsReserved does not publish a second DishDelivered', async () => {
    // GIVEN un plato ya entregado
    const dishes = new InMemoryDishRepository();
    await dishes.createMany([snapshot()]);
    const { bus, useCase } = buildDeliver(dishes);
    await useCase.execute(deliverInput);

    // WHEN SQS reentrega el evento
    await useCase.execute(deliverInput);

    // THEN solo existe un DishDelivered (el contador del pedido no se duplica)
    expect(bus.ofType('DishDelivered')).toHaveLength(1);
  });

  it('reports false for a dish that is already past PREPARING', async () => {
    // GIVEN un plato ya entregado
    const dishes = new InMemoryDishRepository();
    await dishes.createMany([snapshot({ status: 'DELIVERED' })]);
    const { useCase } = buildDeliver(dishes);

    // WHEN se reprocesa
    const delivered = await useCase.execute(deliverInput);

    // THEN no hay nada que hacer
    expect(delivered).toBe(false);
  });

  it('reports false for a dish that does not exist', async () => {
    // GIVEN un repositorio vacío
    const { useCase } = buildDeliver(new InMemoryDishRepository());

    // WHEN llega un IngredientsReserved huérfano
    const delivered = await useCase.execute(deliverInput);

    // THEN se ignora sin lanzar
    expect(delivered).toBe(false);
  });

  it('never delivers a dish that already FAILED', async () => {
    // GIVEN un plato fallido
    const dishes = new InMemoryDishRepository();
    await dishes.createMany([snapshot({ status: 'FAILED' })]);
    const { useCase } = buildDeliver(dishes);

    // WHEN llega un IngredientsReserved tardío
    await useCase.execute(deliverInput);

    // THEN sigue FAILED
    expect(dishes.statusOf('dish-1')).toBe('FAILED');
  });
});

describe('MarkDishPurchasingUseCase', () => {
  const build = (dishes: InMemoryDishRepository) =>
    new MarkDishPurchasingUseCase(dishes, clock(), silentLogger);

  it('moves a waiting dish to PURCHASING so the manager sees it buying', async () => {
    // GIVEN un plato esperando ingredientes
    const dishes = new InMemoryDishRepository();
    await dishes.createMany([snapshot()]);

    // WHEN la bodega publica un faltante
    await build(dishes).execute('dish-1');

    // THEN el plato pasa a PURCHASING
    expect(dishes.statusOf('dish-1')).toBe('PURCHASING');
  });

  it('counts the reservation attempt', async () => {
    // GIVEN un plato esperando ingredientes sin intentos
    const dishes = new InMemoryDishRepository();
    await dishes.createMany([snapshot()]);

    // WHEN se marca como comprando
    await build(dishes).execute('dish-1');

    // THEN attempts = 1
    expect(dishes.dishes.get('dish-1')?.attempts).toBe(1);
  });

  it('leaves an already delivered dish untouched', async () => {
    // GIVEN un plato entregado
    const dishes = new InMemoryDishRepository();
    await dishes.createMany([snapshot({ status: 'DELIVERED' })]);

    // WHEN llega un faltante tardío
    await build(dishes).execute('dish-1');

    // THEN sigue DELIVERED
    expect(dishes.statusOf('dish-1')).toBe('DELIVERED');
  });

  it('is a no-op for an unknown dish', async () => {
    // GIVEN un repositorio vacío
    const dishes = new InMemoryDishRepository();

    // WHEN llega un faltante de un plato desconocido
    await build(dishes).execute('ghost');

    // THEN no se crea nada
    expect(dishes.dishes.size).toBe(0);
  });
});
