import { createHash } from 'node:crypto';
import type { DishIdFactory } from '../../domain/ports/dish-id-factory.port.js';

const HEX = '0123456789abcdef';

/**
 * UUID v7 determinista: los 48 bits de timestamp salen de `occurredAt` y los bits
 * pseudoaleatorios de `sha256(orderId#index)`.
 *
 * El formato sigue siendo UUID v7 (ordenable por tiempo, como exige la spec) pero el
 * valor es reproducible: reintentar el consumer de `OrderPlaced` reescribe los mismos
 * platos en vez de duplicarlos.
 */
export class DeterministicDishIdFactory implements DishIdFactory {
  public forOrder(orderId: string, index: number, occurredAt: string): string {
    const digest = createHash('sha256').update(`${orderId}#${index}`).digest();
    const bytes = new Uint8Array(16);
    bytes.set(digest.subarray(0, 16));

    const parsed = Date.parse(occurredAt);
    const timestamp = Number.isFinite(parsed) ? parsed : 0;
    bytes[0] = (timestamp / 2 ** 40) & 0xff;
    bytes[1] = (timestamp / 2 ** 32) & 0xff;
    bytes[2] = (timestamp / 2 ** 24) & 0xff;
    bytes[3] = (timestamp / 2 ** 16) & 0xff;
    bytes[4] = (timestamp / 2 ** 8) & 0xff;
    bytes[5] = timestamp & 0xff;
    bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x70;
    bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;

    let out = '';
    for (let i = 0; i < 16; i += 1) {
      const byte = bytes[i] ?? 0;
      if (i === 4 || i === 6 || i === 8 || i === 10) out += '-';
      out += HEX[byte >> 4] ?? '0';
      out += HEX[byte & 0x0f] ?? '0';
    }
    return out;
  }
}
