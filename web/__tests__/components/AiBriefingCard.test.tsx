import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AiBriefingCard } from '@/components/AiBriefingCard';
import { makeBriefing } from '../test-utils';

describe('AiBriefingCard', () => {
  describe('degrades without breaking the dashboard (CRITERIO-4.4)', () => {
    it('shows a plain-language notice when the AI fails', () => {
      // GIVEN que la IA falló
      render(<AiBriefingCard briefing={undefined} isError />);

      // WHEN se renderiza la tarjeta
      const notice = screen.getByText(/El asistente no está disponible en este momento/);

      // THEN el aviso es comprensible y tranquiliza al gerente
      expect(notice).toHaveTextContent('el resto del tablero sigue funcionando con normalidad');
    });

    it('does not leak technical details such as HTTP codes', () => {
      // GIVEN que la IA falló
      const { container } = render(<AiBriefingCard briefing={undefined} isError />);

      // WHEN se lee todo el texto visible
      const visible = container.textContent ?? '';

      // THEN no aparece ningún código ni jerga técnica
      expect(visible).not.toMatch(/503|5\d\d|AI_UNAVAILABLE|Gemini|error/i);
    });

    it('offers a retry button that emits onRefresh', () => {
      // GIVEN que la IA falló y hay un manejador de reintento
      const onRefresh = vi.fn();
      render(<AiBriefingCard briefing={undefined} isError onRefresh={onRefresh} />);

      // WHEN el gerente pulsa "Volver a intentar"
      fireEvent.click(screen.getByRole('button', { name: 'Volver a intentar' }));

      // THEN se pide un nuevo briefing
      expect(onRefresh).toHaveBeenCalledTimes(1);
    });

    it('shows the notice instead of an old briefing when the AI fails', () => {
      // GIVEN un briefing previo y un fallo posterior
      render(<AiBriefingCard briefing={makeBriefing()} isError />);

      // WHEN se renderiza
      const oldSummary = screen.queryByText(/12 de 50 platos entregados/);

      // THEN no se muestra un resumen potencialmente desactualizado
      expect(oldSummary).not.toBeInTheDocument();
    });
  });

  describe('happy path', () => {
    it('renders the summary written by the assistant', () => {
      // GIVEN un briefing
      render(<AiBriefingCard briefing={makeBriefing()} isError={false} />);

      // WHEN se renderiza
      const summary = screen.getByText('La jornada va bien: 12 de 50 platos entregados.');

      // THEN el resumen es visible
      expect(summary).toBeInTheDocument();
    });

    it('names the bottleneck ingredient in Spanish', () => {
      // GIVEN un briefing con cuello de botella en el tomate
      render(<AiBriefingCard briefing={makeBriefing()} isError={false} />);

      // WHEN se renderiza
      const warning = screen.getByText('Ingrediente a vigilar: Tomate');

      // THEN el ingrediente aparece traducido
      expect(warning).toBeInTheDocument();
    });

    it('omits the bottleneck block when there is none', () => {
      // GIVEN un briefing sin cuello de botella
      render(<AiBriefingCard briefing={makeBriefing({ bottleneck: null })} isError={false} />);

      // WHEN se busca el bloque de alerta
      const warning = screen.queryByText(/Ingrediente a vigilar/);

      // THEN no se renderiza
      expect(warning).not.toBeInTheDocument();
    });

    it('shows a loading placeholder while the briefing is being prepared', () => {
      // GIVEN que el briefing aún no llega
      render(<AiBriefingCard briefing={undefined} isError={false} isLoading />);

      // WHEN se renderiza
      const loading = screen.getByText('Preparando el resumen de la jornada…');

      // THEN el gerente sabe que está en camino
      expect(loading).toBeInTheDocument();
    });
  });
});
