import { render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import DashboardPage from '@/app/page';
import { getDashboard } from '@/lib/api/dashboard';
import { getBriefing, sendChat } from '@/lib/api/ai';
import {
  advance,
  createWrapper,
  makeBriefing,
  makeBusyDashboard,
  makeEmptyDashboard,
} from '../test-utils';

vi.mock('@/lib/api/dashboard', () => ({ getDashboard: vi.fn() }));
vi.mock('@/lib/api/ai', () => ({ getBriefing: vi.fn(), sendChat: vi.fn() }));
vi.mock('@/lib/api/orders', () => ({ createOrder: vi.fn(), getOrders: vi.fn() }));

const getDashboardMock = vi.mocked(getDashboard);
const getBriefingMock = vi.mocked(getBriefing);
const sendChatMock = vi.mocked(sendChat);

const region = (name: string): HTMLElement => screen.getByRole('region', { name });

function renderPage(): void {
  render(<DashboardPage />, { wrapper: createWrapper() });
}

describe('DashboardPage', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    getBriefingMock.mockResolvedValue(makeBriefing());
    sendChatMock.mockResolvedValue({ reply: 'ok', toolsUsed: [] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** CRITERIO-3.4 */
  describe('empty states render on first load', () => {
    beforeEach(() => {
      getDashboardMock.mockResolvedValue(makeEmptyDashboard());
    });

    it('explains that the kitchen is free when there are no dishes in progress', async () => {
      // GIVEN que no se ha hecho ningún pedido
      renderPage();

      // WHEN carga el dashboard
      await advance(0);

      // THEN el bloque de platos explica el estado vacío en español
      expect(within(region('Platos en preparación')).getByText('La cocina está libre.')).toBeInTheDocument();
    });

    it('explains that there are no orders yet', async () => {
      // GIVEN que no se ha hecho ningún pedido
      renderPage();

      // WHEN carga el dashboard
      await advance(0);

      // THEN el historial explica el estado vacío y qué hacer
      expect(within(region('Historial de pedidos')).getByText('Aún no hay pedidos.')).toBeInTheDocument();
    });

    it('explains that nothing has been bought at the market yet', async () => {
      // GIVEN que no se ha hecho ningún pedido
      renderPage();

      // WHEN carga el dashboard
      await advance(0);

      // THEN el bloque de compras explica el estado vacío
      expect(
        within(region('Compras en la plaza')).getByText('Todavía no hemos ido a la plaza.'),
      ).toBeInTheDocument();
    });

    it('tells the manager how to get started in the empty blocks', async () => {
      // GIVEN que no se ha hecho ningún pedido
      renderPage();

      // WHEN carga el dashboard
      await advance(0);

      // THEN el estado vacío del historial indica la acción siguiente
      expect(
        within(region('Historial de pedidos')).getByText(/Presiona «Pedir platos» para comenzar/),
      ).toBeInTheDocument();
    });

    it('shows 5 units of each of the 10 ingredients in the warehouse', async () => {
      // GIVEN que no se ha hecho ningún pedido
      renderPage();

      // WHEN carga el dashboard
      await advance(0);

      // THEN el inventario muestra 10 ingredientes con 5 unidades cada uno
      const units = within(region('Inventario de la bodega'))
        .getAllByRole('progressbar')
        .map((bar) => bar.getAttribute('aria-valuenow'));
      expect(units).toEqual(Array.from({ length: 10 }, () => '5'));
    });

    it('shows the 6 recipes with their ingredients', async () => {
      // GIVEN que no se ha hecho ningún pedido
      renderPage();

      // WHEN carga el dashboard
      await advance(0);

      // THEN el recetario muestra las 6 recetas
      expect(within(region('Recetas del menú')).getAllByRole('heading', { level: 3 })).toHaveLength(6);
    });

    it('shows a loading placeholder (not an empty state) before the first response', () => {
      // GIVEN una API que aún no ha respondido
      getDashboardMock.mockReturnValue(new Promise<never>(() => undefined));

      // WHEN se renderiza la página, antes de que llegue ningún dato
      renderPage();

      // THEN los bloques muestran "Cargando" en lugar de afirmar que no hay datos
      expect(within(region('Platos en preparación')).getByLabelText('Cargando información')).toBeInTheDocument();
    });
  });

  /** CRITERIO-3.1 */
  describe('shows the five blocks with data', () => {
    it('shows the dish in progress with its status in words', async () => {
      // GIVEN una jornada en curso
      getDashboardMock.mockResolvedValue(makeBusyDashboard());
      renderPage();

      // WHEN carga el dashboard
      await advance(0);

      // THEN se ve la receta y el estado del plato en español
      expect(within(region('Platos en preparación')).getByText('Comprando en la plaza')).toBeInTheDocument();
    });
  });

  /** CRITERIO-3.3 */
  describe('keeps last known data when the API fails', () => {
    beforeEach(() => {
      getDashboardMock
        .mockResolvedValueOnce(makeBusyDashboard())
        .mockRejectedValue(new Error('No hay conexión con el restaurante.'));
    });

    it('keeps the orders history on screen after a failed refresh', async () => {
      // GIVEN un dashboard ya cargado con un pedido de 50 platos (12 entregados)
      renderPage();
      await advance(0);

      // WHEN la API deja de responder en el siguiente refresco
      await advance(5000);

      // THEN el historial sigue mostrando el pedido, no se vacía
      expect(
        within(region('Historial de pedidos')).getByText(/12 de 50 platos entregados/),
      ).toBeInTheDocument();
    });

    it('keeps the warehouse stock on screen after a failed refresh', async () => {
      // GIVEN un dashboard ya cargado con 3 tomates en bodega
      renderPage();
      await advance(0);

      // WHEN la API deja de responder en el siguiente refresco
      await advance(5000);

      // THEN el inventario conserva el último valor conocido
      expect(
        within(region('Inventario de la bodega')).getByRole('progressbar', { name: 'Unidades de Tomate' }),
      ).toHaveAttribute('aria-valuenow', '3');
    });

    it('keeps the dishes in progress on screen after a failed refresh', async () => {
      // GIVEN un dashboard ya cargado con un plato comprando en la plaza
      renderPage();
      await advance(0);

      // WHEN la API deja de responder en el siguiente refresco
      await advance(5000);

      // THEN el plato sigue visible
      expect(within(region('Platos en preparación')).getByText('Classic Burger')).toBeInTheDocument();
    });

    it('keeps the market purchases on screen after a failed refresh', async () => {
      // GIVEN un dashboard ya cargado con una compra de tomate
      renderPage();
      await advance(0);

      // WHEN la API deja de responder en el siguiente refresco
      await advance(5000);

      // THEN la compra sigue en el historial
      expect(within(region('Compras en la plaza')).getByText('Comprado')).toBeInTheDocument();
    });

    it('never replaces the blocks with empty states after a failed refresh', async () => {
      // GIVEN un dashboard ya cargado con datos
      renderPage();
      await advance(0);

      // WHEN la API deja de responder en el siguiente refresco
      await advance(5000);

      // THEN ningún bloque cae al estado vacío "Aún no hay pedidos"
      expect(screen.queryByText('Aún no hay pedidos.')).not.toBeInTheDocument();
    });

    /**
     * BUG REAL (reportado, no corregido): ver `use-dashboard.test.tsx`.
     * `retry: true` impide que la query pase a `error`, así que el aviso
     * "Perdimos la conexión por un momento" nunca se muestra (CRITERIO-3.3:
     * "se muestra un aviso comprensible").
     */
    it('shows a plain-language connection notice', async () => {
      // GIVEN un dashboard ya cargado con datos
      renderPage();
      await advance(0);

      // WHEN la API deja de responder y pasa tiempo suficiente
      await advance(15_000);

      // THEN el gerente ve un aviso comprensible
      expect(screen.getByText('Perdimos la conexión por un momento')).toBeInTheDocument();
    });
  });

  /** CRITERIO-4.4 */
  describe('stays functional when the AI fails', () => {
    beforeEach(() => {
      getDashboardMock.mockResolvedValue(makeBusyDashboard());
      getBriefingMock.mockRejectedValue(new Error('El asistente no está disponible.'));
    });

    it('shows the assistant notice inside the AI card', async () => {
      // GIVEN que la IA está caída
      renderPage();

      // WHEN el briefing falla (incluido su único reintento de 3 s)
      await advance(3500);

      // THEN la tarjeta del asistente muestra un aviso comprensible
      expect(
        within(region('Resumen del asistente')).getByText(/El asistente no está disponible en este momento/),
      ).toBeInTheDocument();
    });

    it('keeps the warehouse block fully functional', async () => {
      // GIVEN que la IA está caída
      renderPage();

      // WHEN el briefing falla
      await advance(3500);

      // THEN el inventario sigue mostrando datos reales
      expect(
        within(region('Inventario de la bodega')).getByRole('progressbar', { name: 'Unidades de Tomate' }),
      ).toHaveAttribute('aria-valuenow', '3');
    });

    it('keeps the orders history fully functional', async () => {
      // GIVEN que la IA está caída
      renderPage();

      // WHEN el briefing falla
      await advance(3500);

      // THEN el historial de pedidos sigue mostrando el pedido
      expect(
        within(region('Historial de pedidos')).getByText(/12 de 50 platos entregados/),
      ).toBeInTheDocument();
    });

    it('keeps the order button usable', async () => {
      // GIVEN que la IA está caída
      renderPage();

      // WHEN el briefing falla
      await advance(3500);

      // THEN el gerente todavía puede pedir platos
      expect(within(region('Pedir platos')).getByRole('button', { name: 'Pedir 25 platos' })).toBeEnabled();
    });

    it('does not show the connection notice for the dashboard', async () => {
      // GIVEN que la IA está caída pero el dashboard responde
      renderPage();

      // WHEN el briefing falla
      await advance(3500);

      // THEN el fallo de la IA no se confunde con una caída del restaurante
      expect(screen.queryByText('Perdimos la conexión por un momento')).not.toBeInTheDocument();
    });
  });
});
