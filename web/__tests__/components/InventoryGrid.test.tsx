import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { INGREDIENTS } from '@restaurant/contracts';
import { InventoryGrid } from '@/components/InventoryGrid';
import { INGREDIENT_LABEL_ES } from '@/lib/labels';
import { makeInventory } from '../test-utils';

describe('InventoryGrid', () => {
  it('renders the 10 ingredients', () => {
    // GIVEN la bodega recién sembrada: 5 unidades de cada uno de los 10 ingredientes
    const items = makeInventory(5);

    // WHEN se renderiza la cuadrícula
    render(<InventoryGrid items={items} />);

    // THEN aparecen los 10 ingredientes, cada uno con su nombre en español
    const names = screen.getAllByRole('progressbar').map((bar) => bar.getAttribute('aria-label'));
    expect(names).toEqual(INGREDIENTS.map((ingredient) => `Unidades de ${INGREDIENT_LABEL_ES[ingredient]}`));
  });

  it('shows 5 units for every ingredient on a fresh warehouse', () => {
    // GIVEN la bodega recién sembrada
    render(<InventoryGrid items={makeInventory(5)} />);

    // WHEN se leen las cantidades expuestas
    const units = screen.getAllByRole('progressbar').map((bar) => bar.getAttribute('aria-valuenow'));

    // THEN todas son 5 (RN-01)
    expect(units).toEqual(Array.from({ length: 10 }, () => '5'));
  });

  it('labels a sold-out ingredient with text, not only color', () => {
    // GIVEN un ingrediente agotado
    render(<InventoryGrid items={makeInventory(5, { meat: 0 })} />);

    // WHEN se renderiza
    const label = screen.getByText('Agotado');

    // THEN el estado se comunica con texto
    expect(label).toBeInTheDocument();
  });

  it('labels a low-stock ingredient with text, not only color', () => {
    // GIVEN un ingrediente con pocas unidades
    render(<InventoryGrid items={makeInventory(5, { tomato: 1 })} />);

    // WHEN se renderiza
    const label = screen.getByText('Quedan pocas');

    // THEN el estado se comunica con texto
    expect(label).toBeInTheDocument();
  });

  it('explains the empty case instead of rendering nothing', () => {
    // GIVEN que aún no hay datos de la bodega
    render(<InventoryGrid items={[]} />);

    // WHEN se renderiza
    const title = screen.getByText('Todavía no podemos mostrar la bodega.');

    // THEN se explica en español
    expect(title).toBeInTheDocument();
  });
});
