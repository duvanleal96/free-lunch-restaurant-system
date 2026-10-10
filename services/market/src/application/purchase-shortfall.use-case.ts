import type { Ingredient } from '@restaurant/contracts';
import {
  createEvent,
  type Clock,
  type EventBus,
  type IdGenerator,
  type Logger,
} from '@restaurant/platform';
import { MarketCircuitOpenError, MarketUnavailableError } from '../domain/errors.js';
import { Purchase } from '../domain/purchase.entity.js';
import type { InventoryReader } from '../domain/ports/inventory-reader.port.js';
import type { MarketGateway } from '../domain/ports/market-gateway.port.js';
import type { PurchaseRepository } from '../domain/ports/purchase-repository.port.js';

export interface PurchaseInput {
  readonly dishId: string;
  readonly orderId: string;
  readonly ingredient: Ingredient;
  readonly needed: number;
  readonly attempt: number;
  readonly causationId: string;
}

export type PurchaseOutcome =
  /** Otra compra ya cubrió el faltante: se descarta sin llamar a la plaza. */
  | { readonly kind: 'already_covered'; readonly stock: number }
  | { readonly kind: 'purchased'; readonly quantity: number }
  /** `quantitySold: 0` — negocio: se reintenta, el plato NO falla (RN-08). */
  | { readonly kind: 'not_available' }
  /** Error de transporte: se reintenta y el circuito se abre (CRITERIO-2.4). */
  | { readonly kind: 'upstream_error' }
  | { readonly kind: 'circuit_open' };

/**
 * Consumer de `IngredientsShortage` — HU-02, paso 4.
 *
 * Tres decisiones cargan todo el peso de este caso de uso:
 *
 *  1. **Releer el stock antes de comprar** (CRITERIO-2.7). La cola entrega un mensaje
 *     en vuelo por ingrediente (`MessageGroupId = ingredient`), así que cuando llega el
 *     mensaje 2 de 50 la compra del mensaje 1 ya se aplicó. Si el faltante está cubierto
 *     no se gasta una llamada a la plaza.
 *  2. **`quantitySold: 0` no es un error** (RN-08): se registra como `NOT_AVAILABLE`,
 *     se reencola con backoff y el plato sigue esperando. Nunca pasa a `FAILED`.
 *  3. **Todo intento se registra** (RN-09), incluidos los fallos de transporte.
 */
export class PurchaseShortfallUseCase {
  public constructor(
    private readonly market: MarketGateway,
    private readonly purchases: PurchaseRepository,
    private readonly inventory: InventoryReader,
    private readonly bus: EventBus,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
    private readonly logger: Logger,
  ) {}

  public async execute(input: PurchaseInput): Promise<PurchaseOutcome> {
    const stock = await this.inventory.quantityOf(input.ingredient);
    if (stock >= input.needed) {
      this.logger.info('purchase_skipped_already_covered', {
        ingredient: input.ingredient,
        stock,
        needed: input.needed,
      });
      return { kind: 'already_covered', stock };
    }

    const purchaseId = this.ids.next();
    const createdAt = this.clock.nowIso();
    const shortfall = input.needed - stock; // RN-07: solo lo que falta.

    try {
      const quote = await this.market.buy(input.ingredient);
      const purchase = Purchase.completed({
        purchaseId,
        ingredient: input.ingredient,
        quantityRequested: shortfall,
        quantitySold: quote.quantitySold,
        attempt: input.attempt,
        latencyMs: quote.latencyMs,
        dishId: input.dishId,
        createdAt,
      });
      await this.purchases.record(purchase.toSnapshot());

      if (purchase.quantitySold > 0) {
        await this.bus.publish({
          envelope: createEvent(
            'IngredientsPurchased',
            {
              ingredient: input.ingredient,
              quantity: purchase.quantitySold,
              purchaseId,
              dishId: input.dishId,
            },
            { correlationId: input.orderId, causationId: input.causationId },
            { clock: this.clock, ids: this.ids },
          ),
          groupId: input.ingredient,
        });
        this.logger.info('ingredients_purchased', {
          ingredient: input.ingredient,
          quantity: purchase.quantitySold,
          requested: shortfall,
        });
        return { kind: 'purchased', quantity: purchase.quantitySold };
      }

      await this.publishFailure(input, purchaseId, 'NOT_AVAILABLE');
      this.logger.info('market_not_available', {
        ingredient: input.ingredient,
        attempt: input.attempt,
      });
      return { kind: 'not_available' };
    } catch (error) {
      if (error instanceof MarketCircuitOpenError) {
        this.logger.warn('market_circuit_open', { ingredient: input.ingredient });
        return { kind: 'circuit_open' };
      }
      if (error instanceof MarketUnavailableError) {
        await this.purchases.record(
          Purchase.upstreamError({
            purchaseId,
            ingredient: input.ingredient,
            quantityRequested: shortfall,
            attempt: input.attempt,
            latencyMs: 0,
            dishId: input.dishId,
            createdAt,
          }).toSnapshot(),
        );
        await this.publishFailure(input, purchaseId, 'UPSTREAM_ERROR');
        this.logger.error('market_upstream_error', {
          ingredient: input.ingredient,
          attempts: error.attempts,
        });
        return { kind: 'upstream_error' };
      }
      throw error;
    }
  }

  private async publishFailure(
    input: PurchaseInput,
    purchaseId: string,
    reason: 'NOT_AVAILABLE' | 'UPSTREAM_ERROR',
  ): Promise<void> {
    await this.bus.publish({
      envelope: createEvent(
        'PurchaseFailed',
        {
          ingredient: input.ingredient,
          purchaseId,
          reason,
          attempt: Math.max(1, input.attempt),
        },
        { correlationId: input.orderId, causationId: input.causationId },
        { clock: this.clock, ids: this.ids },
      ),
      groupId: input.ingredient,
    });
  }
}
