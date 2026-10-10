import type { SecretReader } from '../../domain/ports/secret-reader.port.js';

/** Solo para desarrollo local (`GEMINI_API_KEY` en el entorno). */
export class StaticSecretReader implements SecretReader {
  constructor(private readonly value: string) {}

  read(): Promise<string> {
    return Promise.resolve(this.value);
  }
}
