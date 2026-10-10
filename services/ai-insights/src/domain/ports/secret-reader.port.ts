/**
 * Puerto de lectura de secretos. La implementación de producción es SSM
 * Parameter Store (SecureString). Nunca hay API keys en el repositorio.
 */
export interface SecretReader {
  read(reference: string): Promise<string>;
}
