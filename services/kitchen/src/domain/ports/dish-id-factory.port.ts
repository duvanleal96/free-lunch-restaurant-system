/**
 * Genera el identificador de cada plato de un pedido.
 *
 * Es determinista por `(orderId, index)` a propósito: si el consumer de `OrderPlaced`
 * falla a mitad de la creación de los N platos, SQS reentrega el evento y la escritura
 * vuelve a caer sobre las MISMAS claves en lugar de duplicar platos (RN-13).
 */
export interface DishIdFactory {
  forOrder(orderId: string, index: number, occurredAt: string): string;
}
