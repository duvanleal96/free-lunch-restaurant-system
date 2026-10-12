import type { Logger } from '@restaurant/platform';
import {
  BatchGetCommand,
  QueryCommand,
  UpdateCommand,
  type DynamoDBDocumentClient,
} from '@aws-sdk/lib-dynamodb';
import {
  DishResponseSchema,
  INGREDIENTS,
  InventoryItemResponseSchema,
  PurchaseResponseSchema,
  type DishResponse,
  type DishStatus,
  type InventoryItemResponse,
  type PurchaseResponse,
} from '@restaurant/contracts';
import { GSI } from '../../config/env.js';
import type { DeliveredSample } from '../../domain/dashboard.js';
import type {
  DemoResetGateway,
  DishRepository,
  InventoryRepository,
  PurchaseRepository,
} from '../../domain/ports/read-models.port.js';

/** Los 10 ingredientes son una lista cerrada: se leen por clave con `BatchGetItem`. */
export class DynamoInventoryReadRepository implements InventoryRepository {
  public constructor(
    private readonly doc: DynamoDBDocumentClient,
    private readonly tableName: string,
  ) {}

  public async list(): Promise<readonly InventoryItemResponse[]> {
    const result = await this.doc.send(
      new BatchGetCommand({
        RequestItems: {
          [this.tableName]: {
            Keys: INGREDIENTS.map((ingredient) => ({ ingredient })),
            ProjectionExpression: 'ingredient, quantity, updatedAt',
          },
        },
      }),
    );
    const items = result.Responses?.[this.tableName] ?? [];
    const parsed = items.flatMap((item) => {
      const candidate = InventoryItemResponseSchema.safeParse(item);
      return candidate.success ? [candidate.data] : [];
    });
    const byIngredient = new Map(parsed.map((item) => [item.ingredient, item]));
    // CRITERIO-3.4: el dashboard muestra siempre los 10, aunque la semilla aún no corriera.
    return INGREDIENTS.map(
      (ingredient) =>
        byIngredient.get(ingredient) ?? {
          ingredient,
          quantity: 0,
          updatedAt: new Date(0).toISOString(),
        },
    );
  }
}

export class DynamoDishReadRepository implements DishRepository {
  public constructor(
    private readonly doc: DynamoDBDocumentClient,
    private readonly tableName: string,
    /** Opcional: sin él, un descarte por esquema sería invisible. */
    private readonly logger?: Logger,
  ) {}

  public async listByStatus(
    statuses: readonly DishStatus[],
    limit: number,
  ): Promise<readonly DishResponse[]> {
    const perStatus = Math.max(1, Math.ceil(limit / Math.max(statuses.length, 1)));
    const pages = await Promise.all(
      statuses.map((status) =>
        this.doc.send(
          new QueryCommand({
            TableName: this.tableName,
            IndexName: GSI.dishesByStatus,
            KeyConditionExpression: '#status = :status',
            ExpressionAttributeNames: { '#status': 'status' },
            ExpressionAttributeValues: { ':status': status },
            ScanIndexForward: false,
            Limit: perStatus,
          }),
        ),
      ),
    );
    const items = pages.flatMap((page) => page.Items ?? []);
    const parsed = items.flatMap((item) => {
      const result = DishResponseSchema.safeParse(item);
      if (result.success) return [result.data];
      // Un descarte silencioso aquí hace que el tablero muestre "la cocina está libre"
      // con decenas de platos en preparación: el síntoma no se parece en nada a la
      // causa. Normalmente significa que el GSI no proyecta algún campo del contrato.
      this.logger?.warn('dish_dropped_by_schema', {
        reason: result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        projected: Object.keys(item),
      });
      return [];
    });
    return parsed.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit);
  }

  public async countByStatus(statuses: readonly DishStatus[]): Promise<number> {
    const counts = await Promise.all(
      statuses.map(async (status) => {
        const page = await this.doc.send(
          new QueryCommand({
            TableName: this.tableName,
            IndexName: GSI.dishesByStatus,
            KeyConditionExpression: '#status = :status',
            ExpressionAttributeNames: { '#status': 'status' },
            ExpressionAttributeValues: { ':status': status },
            // No transfiere los ítems: solo cuenta. Barato aunque haya cientos.
            Select: 'COUNT',
          }),
        );
        return page.Count ?? 0;
      }),
    );
    return counts.reduce((total, n) => total + n, 0);
  }

  public async listByOrder(orderId: string, limit: number): Promise<readonly DishResponse[]> {
    const result = await this.doc.send(
      new QueryCommand({
        TableName: this.tableName,
        IndexName: GSI.dishesByOrder,
        KeyConditionExpression: 'orderId = :orderId',
        ExpressionAttributeValues: { ':orderId': orderId },
        Limit: limit,
      }),
    );
    return (result.Items ?? []).flatMap((item) => {
      const parsed = DishResponseSchema.safeParse(item);
      return parsed.success ? [parsed.data] : [];
    });
  }

  public async sampleDelivered(limit: number): Promise<readonly DeliveredSample[]> {
    const result = await this.doc.send(
      new QueryCommand({
        TableName: this.tableName,
        IndexName: GSI.dishesByStatus,
        KeyConditionExpression: '#status = :status',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: { ':status': 'DELIVERED' },
        ScanIndexForward: false,
        Limit: limit,
        ProjectionExpression: 'createdAt, deliveredAt',
      }),
    );
    return (result.Items ?? []).flatMap((item) => {
      const createdAt = item['createdAt'];
      const deliveredAt = item['deliveredAt'];
      return typeof createdAt === 'string' && typeof deliveredAt === 'string'
        ? [{ createdAt, deliveredAt }]
        : [];
    });
  }
}

export class DynamoPurchaseReadRepository implements PurchaseRepository {
  public constructor(
    private readonly doc: DynamoDBDocumentClient,
    private readonly tableName: string,
  ) {}

  /** Una `Query` por ingrediente sobre el GSI `byIngredient`: 10 consultas, cero `Scan`. */
  public async listRecent(limit: number): Promise<readonly PurchaseResponse[]> {
    const perIngredient = Math.max(2, Math.ceil(limit / INGREDIENTS.length) + 1);
    const pages = await Promise.all(
      INGREDIENTS.map((ingredient) =>
        this.doc.send(
          new QueryCommand({
            TableName: this.tableName,
            IndexName: GSI.purchasesByIngredient,
            KeyConditionExpression: 'ingredient = :ingredient',
            ExpressionAttributeValues: { ':ingredient': ingredient },
            ScanIndexForward: false,
            Limit: perIngredient,
          }),
        ),
      ),
    );
    return pages
      .flatMap((page) => page.Items ?? [])
      .flatMap((item) => {
        const parsed = PurchaseResponseSchema.safeParse(item);
        return parsed.success ? [parsed.data] : [];
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }
}

/** Adaptador exclusivo del endpoint de administración de la demo. */
export class DynamoDemoResetGateway implements DemoResetGateway {
  public constructor(
    private readonly doc: DynamoDBDocumentClient,
    private readonly inventoryTable: string,
  ) {}

  /**
   * RN-01 — vuelve a 5 unidades por ingrediente.
   *
   * Es `UpdateItem`, no `PutItem`: crea el ítem si no existe y lo reescribe si existe,
   * usando la única acción que la política `AdminResetInventory` concede sobre una
   * tabla ajena. Ni borra ítems ni puede tocar `dishes` o `purchases`.
   */
  public async reseedInventory(quantityPerIngredient: number, now: string): Promise<void> {
    await Promise.all(
      INGREDIENTS.map((ingredient) =>
        this.doc.send(
          new UpdateCommand({
            TableName: this.inventoryTable,
            Key: { ingredient },
            UpdateExpression:
              'SET quantity = :quantity, totalConsumed = :zero, ' +
              'totalPurchased = :zero, updatedAt = :now',
            ExpressionAttributeValues: {
              ':quantity': quantityPerIngredient,
              ':zero': 0,
              ':now': now,
            },
          }),
        ),
      ),
    );
  }
}
