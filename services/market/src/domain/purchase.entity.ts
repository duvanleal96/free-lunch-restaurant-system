import type { Ingredient, PurchaseResponse, PurchaseStatus } from '@restaurant/contracts';

export interface PurchaseSnapshot {
  readonly purchaseId: string;
  readonly ingredient: Ingredient;
  readonly quantityRequested: number;
  readonly quantitySold: number;
  readonly status: PurchaseStatus;
  readonly attempt: number;
  readonly latencyMs: number;
  readonly dishId: string | null;
  readonly createdAt: string;
}

export interface PurchaseDraft {
  readonly purchaseId: string;
  readonly ingredient: Ingredient;
  readonly quantityRequested: number;
  readonly quantitySold: number;
  readonly attempt: number;
  readonly latencyMs: number;
  readonly dishId: string | null;
  readonly createdAt: string;
}

/**
 * RN-08 — `quantitySold = 0` NO es un fallo del sistema, es "hoy no hay".
 * De ahí que el estado se derive del número vendido y no de una excepción.
 */
export const deriveStatus = (quantitySold: number): PurchaseStatus =>
  quantitySold > 0 ? 'SUCCESS' : 'NOT_AVAILABLE';

/** RN-09 — toda compra se registra en el historial, exitosa o no. */
export class Purchase {
  private constructor(private readonly snapshot: PurchaseSnapshot) {}

  public static completed(draft: PurchaseDraft): Purchase {
    return new Purchase({ ...draft, status: deriveStatus(draft.quantitySold) });
  }

  /** Fallo de transporte: queda registrado igual, con `quantitySold: 0`. */
  public static upstreamError(draft: Omit<PurchaseDraft, 'quantitySold'>): Purchase {
    return new Purchase({ ...draft, quantitySold: 0, status: 'UPSTREAM_ERROR' });
  }

  public get status(): PurchaseStatus {
    return this.snapshot.status;
  }

  public get purchaseId(): string {
    return this.snapshot.purchaseId;
  }

  public get quantitySold(): number {
    return this.snapshot.quantitySold;
  }

  public toSnapshot(): PurchaseSnapshot {
    return this.snapshot;
  }

  public toResponse(): PurchaseResponse {
    const { dishId: _dishId, ...rest } = this.snapshot;
    return rest;
  }
}
