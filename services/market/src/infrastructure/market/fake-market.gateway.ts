import type { Ingredient } from '@restaurant/contracts';
import { MarketUnavailableError } from '../../domain/errors.js';
import type { MarketGateway, MarketQuote } from '../../domain/ports/market-gateway.port.js';

export type FakeMarketScript =
  | { readonly kind: 'sell'; readonly quantity: number }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'error' };

/**
 * Adaptador de test del puerto `MarketGateway` (ADR-0003).
 * Permite guionizar la plaza: vender, responder `quantitySold: 0` de forma sostenida
 * o fallar, que son exactamente los tres escenarios de CRITERIO-2.2/2.3/2.4.
 */
export class FakeMarketGateway implements MarketGateway {
  public readonly calls: Ingredient[] = [];

  private index = 0;

  public constructor(
    private readonly script: readonly FakeMarketScript[] = [{ kind: 'sell', quantity: 4 }],
    private readonly latencyMs = 420,
  ) {}

  public async buy(ingredient: Ingredient): Promise<MarketQuote> {
    this.calls.push(ingredient);
    const step = this.script[Math.min(this.index, this.script.length - 1)];
    this.index += 1;

    switch (step?.kind) {
      case 'error':
        throw new MarketUnavailableError(ingredient, 3, 'fallo simulado de la plaza');
      case 'unavailable':
        return { quantitySold: 0, latencyMs: this.latencyMs, attempts: 1 };
      default:
        return { quantitySold: step?.quantity ?? 0, latencyMs: this.latencyMs, attempts: 1 };
    }
  }
}
