/**
 * Puerto de aleatoriedad. Lo usan el jitter del backoff y la selección de receta;
 * inyectarlo es lo que vuelve deterministas los tests de Fase 3 (ADR-0003).
 */
export interface RandomSource {
  /** Número en el intervalo [0, 1). */
  next(): number;
}
