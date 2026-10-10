import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OrderButton } from '@/components/OrderButton';
import { useCreateOrder } from '@/hooks/use-create-order';
import { createOrder } from '@/lib/api/orders';
import { createWrapper, deferred, makeOrder } from '../test-utils';

vi.mock('@/lib/api/orders', () => ({ createOrder: vi.fn(), getOrders: vi.fn() }));

const createOrderMock = vi.mocked(createOrder);

/** Cableado idéntico al de `app/page.tsx`: hook real + componente real, API mockeada. */
function OrderButtonWithHook() {
  const order = useCreateOrder();
  return (
    <OrderButton
      onSubmit={order.submit}
      isPending={order.isPending}
      errorMessage={order.errorMessage}
      lastOrder={order.lastOrder}
    />
  );
}

describe('OrderButton', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  describe('disables while pending', () => {
    it('disables the submit button while the order is being sent', () => {
      // GIVEN un envío en curso
      render(<OrderButton onSubmit={vi.fn()} isPending />);

      // WHEN el gerente mira el botón
      const submit = screen.getByRole('button', { name: /Enviando el pedido a la cocina/ });

      // THEN no se puede volver a pulsar
      expect(submit).toBeDisabled();
    });

    it('announces the busy state to assistive technology', () => {
      // GIVEN un envío en curso
      render(<OrderButton onSubmit={vi.fn()} isPending />);

      // WHEN se consulta el botón de envío
      const submit = screen.getByRole('button', { name: /Enviando el pedido a la cocina/ });

      // THEN expone aria-busy
      expect(submit).toHaveAttribute('aria-busy', 'true');
    });

    it('does not emit onSubmit when clicked while pending', () => {
      // GIVEN un envío en curso
      const onSubmit = vi.fn();
      render(<OrderButton onSubmit={onSubmit} isPending />);

      // WHEN se hace clic sobre el botón deshabilitado
      fireEvent.click(screen.getByRole('button', { name: /Enviando el pedido a la cocina/ }));

      // THEN no sale ningún evento
      expect(onSubmit).not.toHaveBeenCalled();
    });
  });

  describe('quantity', () => {
    it('submits the default quantity of 25 dishes', () => {
      // GIVEN el botón en reposo
      const onSubmit = vi.fn();
      render(<OrderButton onSubmit={onSubmit} isPending={false} />);

      // WHEN se pulsa "Pedir"
      fireEvent.click(screen.getByRole('button', { name: 'Pedir 25 platos' }));

      // THEN se emite la cantidad por defecto
      expect(onSubmit).toHaveBeenCalledWith(25);
    });

    it('clamps a quantity above the maximum to 500 (CRITERIO-1.2)', () => {
      // GIVEN el botón en reposo
      render(<OrderButton onSubmit={vi.fn()} isPending={false} />);

      // WHEN se escribe una cantidad fuera de rango
      fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '9999' } });

      // THEN el botón ofrece el máximo permitido
      expect(screen.getByRole('button', { name: 'Pedir 500 platos' })).toBeInTheDocument();
    });

    it('clamps zero to a single dish', () => {
      // GIVEN el botón en reposo
      render(<OrderButton onSubmit={vi.fn()} isPending={false} />);

      // WHEN se escribe cero
      fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '0' } });

      // THEN el botón ofrece un solo plato, en singular
      expect(screen.getByRole('button', { name: 'Pedir 1 plato' })).toBeInTheDocument();
    });
  });

  describe('feedback', () => {
    it('shows the error message in plain language', () => {
      // GIVEN un fallo al enviar
      render(
        <OrderButton
          onSubmit={vi.fn()}
          isPending={false}
          errorMessage="No se pudo enviar el pedido. Intenta de nuevo."
        />,
      );

      // WHEN se renderiza
      const message = screen.getByText('No se pudo enviar el pedido. Intenta de nuevo.');

      // THEN el gerente lo ve
      expect(message).toBeInTheDocument();
    });
  });

  /**
   * CRITERIO-1.3. El botón y el hook trabajan juntos con la API mockeada
   * (nunca hay red). El caso fino del mismo frame está cubierto, a nivel de
   * hook, en `hooks/use-create-order.test.tsx`.
   */
  describe('double click (integration with useCreateOrder)', () => {
    it('sends a single request when clicked twice in the same tick', async () => {
      // GIVEN una petición que queda en vuelo
      const inFlight = deferred<ReturnType<typeof makeOrder>>();
      createOrderMock.mockReturnValue(inFlight.promise);
      render(<OrderButtonWithHook />, { wrapper: createWrapper() });
      const submit = screen.getByRole('button', { name: 'Pedir 25 platos' });

      // WHEN dos clics llegan dentro del mismo `act`, sin que React renderice entre ellos
      act(() => {
        fireEvent.click(submit);
        fireEvent.click(submit);
      });
      await act(async () => {
        inFlight.resolve(makeOrder());
      });
      await waitFor(() => expect(screen.getByText(/Pedido recibido/)).toBeInTheDocument());

      // THEN solo salió una petición
      expect(createOrderMock).toHaveBeenCalledTimes(1);
    });

    it('disables the button while the request is in flight', async () => {
      // GIVEN una petición que queda en vuelo
      createOrderMock.mockReturnValue(deferred<ReturnType<typeof makeOrder>>().promise);
      render(<OrderButtonWithHook />, { wrapper: createWrapper() });

      // WHEN el gerente pulsa una vez
      fireEvent.click(screen.getByRole('button', { name: 'Pedir 25 platos' }));

      // THEN el botón queda deshabilitado mientras dura el envío
      const busy = await screen.findByRole('button', { name: /Enviando el pedido a la cocina/ });
      expect(busy).toBeDisabled();
    });
  });
});
