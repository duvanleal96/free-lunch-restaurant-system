import { randomUUID, randomFillSync } from 'node:crypto';
import type { IdGenerator } from '../../domain/id-generator.port.js';

const HEX = '0123456789abcdef';

/**
 * UUID v7 (RFC 9562): 48 bits de timestamp en milisegundos + 74 bits aleatorios.
 * Se eligen frente a v4 porque son ordenables por tiempo, lo que mantiene las
 * claves de DynamoDB razonablemente distribuidas sin perder el orden natural.
 */
export class UuidV7Generator implements IdGenerator {
  public next(): string {
    const bytes = new Uint8Array(16);
    randomFillSync(bytes);

    const timestamp = Date.now();
    bytes[0] = (timestamp / 2 ** 40) & 0xff;
    bytes[1] = (timestamp / 2 ** 32) & 0xff;
    bytes[2] = (timestamp / 2 ** 24) & 0xff;
    bytes[3] = (timestamp / 2 ** 16) & 0xff;
    bytes[4] = (timestamp / 2 ** 8) & 0xff;
    bytes[5] = timestamp & 0xff;
    bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x70; // versión 7
    bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80; // variante RFC 4122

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

export const uuidV7: IdGenerator = new UuidV7Generator();

/** UUID v4 para claves donde el orden temporal no aporta nada (p. ej. traceId). */
export const newTraceId = (): string => randomUUID();
