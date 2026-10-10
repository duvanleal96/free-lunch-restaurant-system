import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import type { SecretReader } from '../../domain/ports/secret-reader.port.js';
import type { Clock } from '../../domain/ports/clock.port.js';

/** La API key se cachea en memoria para no pagar un GetParameter por invocación. */
const DEFAULT_TTL_MS = 5 * 60 * 1_000;

/**
 * Lee la API key de Gemini desde SSM Parameter Store como SecureString.
 * El repositorio solo conoce el NOMBRE del parámetro, nunca su valor.
 */
export class SsmSecretReader implements SecretReader {
  private readonly cache = new Map<string, { value: string; expiresAtMs: number }>();

  constructor(
    private readonly client: SSMClient,
    private readonly clock: Clock,
    private readonly ttlMs: number = DEFAULT_TTL_MS,
  ) {}

  async read(reference: string): Promise<string> {
    const cached = this.cache.get(reference);
    if (cached && cached.expiresAtMs > this.clock.epochMs()) return cached.value;

    const response = await this.client.send(
      new GetParameterCommand({ Name: reference, WithDecryption: true }),
    );

    const value = response.Parameter?.Value;
    if (value === undefined || value.trim() === '') {
      throw new Error(`El parámetro SSM "${reference}" está vacío o no existe.`);
    }

    this.cache.set(reference, { value, expiresAtMs: this.clock.epochMs() + this.ttlMs });
    return value;
  }
}

export function createSsmClient(region: string): SSMClient {
  return new SSMClient({ region });
}
