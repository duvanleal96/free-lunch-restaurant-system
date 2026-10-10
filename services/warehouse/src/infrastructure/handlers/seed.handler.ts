import { getContainer } from '../composition.js';

const container = getContainer();

/**
 * Handler de semilla (RN-01). Se invoca una vez tras desplegar la infraestructura.
 * Es idempotente: ejecutarlo de nuevo no reinicia una jornada en curso.
 */
export const handler = async (): Promise<{ created: number; total: number }> =>
  container.seedInventory.execute();
