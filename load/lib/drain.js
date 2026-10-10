// ---------------------------------------------------------------------------
// Espera a que TODOS los pedidos visibles lleguen a un estado terminal y mide
// las invariantes de la saga. Se usa en `teardown()` de load y soak, y como
// base conceptual del monitor de burst-500.
// ---------------------------------------------------------------------------
import { sleep } from 'k6';
import { Counter } from 'k6/metrics';
import { getInventory, listOrders } from './common.js';

export const ordersIncomplete = new Counter('orders_incomplete_at_end');
export const dishesLostTotal = new Counter('dishes_lost');
export const dishesFailedTotal = new Counter('dishes_failed');
export const inventoryNegative = new Counter('inventory_negative_observations');

const TERMINAL = new Set(['COMPLETED', 'PARTIALLY_FAILED']);

/**
 * @param {number} timeoutS  Tiempo máximo de espera (sin SLA en la spec: es un presupuesto propuesto).
 * @param {number} pollS     Intervalo de sondeo.
 */
export const drainAllOrders = (timeoutS, pollS = 5) => {
  const deadline = Date.now() + timeoutS * 1000;
  let orders = [];
  for (;;) {
    const inventory = getInventory();
    if (inventory) {
      for (const item of inventory) if (item.quantity < 0) inventoryNegative.add(1);
    }
    orders = listOrders(50) || orders;
    const open = orders.filter((o) => !TERMINAL.has(o.status));
    if (open.length === 0 || Date.now() >= deadline) break;
    sleep(pollS);
  }

  const open = orders.filter((o) => !TERMINAL.has(o.status));
  ordersIncomplete.add(open.length);
  for (const o of orders) {
    if (TERMINAL.has(o.status)) {
      dishesLostTotal.add(Math.max(0, o.quantity - o.deliveredCount - o.failedCount));
    }
    dishesFailedTotal.add(o.failedCount);
  }
  if (open.length > 0) {
    console.error(
      `[drain] ${open.length} pedido(s) sin terminar tras ${timeoutS}s: ` +
        open.map((o) => `${o.orderId}:${o.deliveredCount}/${o.quantity}`).join(', '),
    );
  }
};
