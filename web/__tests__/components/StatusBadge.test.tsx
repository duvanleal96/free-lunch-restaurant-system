import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  DISH_STATUS_LABEL_ES,
  DishStatusSchema,
  ORDER_STATUS_LABEL_ES,
  OrderStatusSchema,
  PurchaseStatusSchema,
} from '@restaurant/contracts';
import { StatusBadge } from '@/components/StatusBadge';
import { PURCHASE_STATUS_LABEL_ES } from '@/lib/labels';

/**
 * Accesibilidad: un estado nunca puede depender solo del color. Por eso estos
 * tests afirman sobre el texto visible y la semántica de los íconos, jamás
 * sobre clases CSS de color.
 */
describe('StatusBadge is distinguishable without relying on color alone', () => {
  describe('text label', () => {
    it.each(DishStatusSchema.options)('dish %s renders its Spanish label', (status) => {
      // GIVEN un estado de plato
      render(<StatusBadge kind="dish" status={status} />);

      // WHEN se lee el texto visible
      const label = screen.getByText(DISH_STATUS_LABEL_ES[status]);

      // THEN el estado está escrito
      expect(label).toBeInTheDocument();
    });

    it.each(OrderStatusSchema.options)('order %s renders its Spanish label', (status) => {
      // GIVEN un estado de pedido
      render(<StatusBadge kind="order" status={status} />);

      // WHEN se lee el texto visible
      const label = screen.getByText(ORDER_STATUS_LABEL_ES[status]);

      // THEN el estado está escrito
      expect(label).toBeInTheDocument();
    });

    it.each(PurchaseStatusSchema.options)('purchase %s renders its Spanish label', (status) => {
      // GIVEN un estado de compra
      render(<StatusBadge kind="purchase" status={status} />);

      // WHEN se lee el texto visible
      const label = screen.getByText(PURCHASE_STATUS_LABEL_ES[status]);

      // THEN el estado está escrito
      expect(label).toBeInTheDocument();
    });
  });

  describe('uniqueness', () => {
    it('gives every dish status a different text, even those that share a color', () => {
      // GIVEN los 7 estados de plato renderizados juntos (varios comparten paleta)
      render(
        <ul aria-label="estados">
          {DishStatusSchema.options.map((status) => (
            <li key={status}>
              <StatusBadge kind="dish" status={status} />
            </li>
          ))}
        </ul>,
      );

      // WHEN se recoge el texto de cada uno
      const texts = within(screen.getByRole('list', { name: 'estados' }))
        .getAllByRole('listitem')
        .map((item) => item.textContent);

      // THEN no hay dos iguales: un lector de pantalla los distingue sin ver el color
      expect(new Set(texts).size).toBe(DishStatusSchema.options.length);
    });

    it('gives every order status a different text', () => {
      // GIVEN los 4 estados de pedido renderizados juntos
      render(
        <ul aria-label="estados">
          {OrderStatusSchema.options.map((status) => (
            <li key={status}>
              <StatusBadge kind="order" status={status} />
            </li>
          ))}
        </ul>,
      );

      // WHEN se recoge el texto de cada uno
      const texts = within(screen.getByRole('list', { name: 'estados' }))
        .getAllByRole('listitem')
        .map((item) => item.textContent);

      // THEN no hay dos iguales
      expect(new Set(texts).size).toBe(OrderStatusSchema.options.length);
    });

    it('gives every purchase status a different text', () => {
      // GIVEN los 3 estados de compra renderizados juntos
      render(
        <ul aria-label="estados">
          {PurchaseStatusSchema.options.map((status) => (
            <li key={status}>
              <StatusBadge kind="purchase" status={status} />
            </li>
          ))}
        </ul>,
      );

      // WHEN se recoge el texto de cada uno
      const texts = within(screen.getByRole('list', { name: 'estados' }))
        .getAllByRole('listitem')
        .map((item) => item.textContent);

      // THEN no hay dos iguales
      expect(new Set(texts).size).toBe(PurchaseStatusSchema.options.length);
    });
  });

  describe('icon', () => {
    it.each(DishStatusSchema.options)(
      'dish %s pairs its text with a decorative icon hidden from screen readers',
      (status) => {
        // GIVEN un estado de plato
        const { container } = render(<StatusBadge kind="dish" status={status} />);

        // WHEN se busca el ícono (oculto al árbol de accesibilidad, no hay rol que consultar)
        const icon = container.querySelector('svg');

        // THEN existe y es decorativo: el texto ya cubre la información
        expect(icon).toHaveAttribute('aria-hidden', 'true');
      },
    );

    it('keeps the label as the accessible text, with no extra spoken content from the icon', () => {
      // GIVEN un plato entregado
      const { container } = render(<StatusBadge kind="dish" status="DELIVERED" />);

      // WHEN se lee todo el texto del badge
      const spoken = container.textContent;

      // THEN es exactamente la etiqueta, sin ruido del ícono
      expect(spoken).toBe(DISH_STATUS_LABEL_ES.DELIVERED);
    });
  });
});
