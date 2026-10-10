import type { Ingredient, PurchaseStatus, ErrorCode } from '@restaurant/contracts';

/**
 * Copy visible para el gerente. Los enums y sus etiquetas de dominio
 * (`DISH_STATUS_LABEL_ES`, `ORDER_STATUS_LABEL_ES`) viven en `@restaurant/contracts`.
 * Aquí solo se traduce lo que es exclusivamente de interfaz.
 */

/** Los ingredientes son `code` en inglés por contrato con la plaza; se muestran en español. */
export const INGREDIENT_LABEL_ES: Readonly<Record<Ingredient, string>> = Object.freeze({
  tomato: 'Tomate',
  lemon: 'Limón',
  potato: 'Papa',
  rice: 'Arroz',
  ketchup: 'Salsa de tomate',
  lettuce: 'Lechuga',
  onion: 'Cebolla',
  cheese: 'Queso',
  meat: 'Carne',
  chicken: 'Pollo',
});

export const PURCHASE_STATUS_LABEL_ES: Readonly<Record<PurchaseStatus, string>> = Object.freeze({
  SUCCESS: 'Comprado',
  NOT_AVAILABLE: 'Sin existencias en la plaza',
  UPSTREAM_ERROR: 'La plaza no respondió',
});

/** Explicación de cada compra en lenguaje de negocio, sin jerga. */
export const PURCHASE_STATUS_HINT_ES: Readonly<Record<PurchaseStatus, string>> = Object.freeze({
  SUCCESS: 'La plaza vendió el ingrediente y ya está en la bodega.',
  NOT_AVAILABLE: 'La plaza no tenía existencias. Se vuelve a intentar automáticamente.',
  UPSTREAM_ERROR: 'No se pudo contactar a la plaza. Se vuelve a intentar automáticamente.',
});

/** Mensajes de error de la API traducidos a algo accionable para una persona no técnica. */
export const ERROR_MESSAGE_ES: Readonly<Record<ErrorCode, string>> = Object.freeze({
  INVALID_QUANTITY: 'La cantidad de platos debe ser un número entero entre 1 y 500.',
  MISSING_IDEMPOTENCY_KEY: 'No se pudo enviar el pedido. Intenta de nuevo.',
  INVALID_BODY: 'No se pudo enviar el pedido. Intenta de nuevo.',
  ORDER_NOT_FOUND: 'No encontramos ese pedido.',
  NOT_FOUND: 'No encontramos lo que buscabas.',
  ORDER_IN_PROGRESS: 'Ya estamos registrando ese pedido. Un momento.',
  AI_UNAVAILABLE: 'El asistente no está disponible en este momento.',
  INTERNAL_ERROR: 'Algo salió mal al procesar la solicitud. Se reintentará automáticamente.',
});

/** Aviso genérico cuando no hay conexión con el backend (CRITERIO-3.3). */
export const OFFLINE_NOTICE_ES =
  'No pudimos conectarnos con el restaurante. Estás viendo la última información conocida y seguimos reintentando solos.';
