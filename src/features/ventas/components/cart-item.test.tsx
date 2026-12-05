import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { CartItem } from './cart-item';

describe('CartItem', () => {
  it('muestra el factor a unidad de stock y permite seleccionar la presentación', () => {
    const onUpdateUnit = vi.fn();
    render(
      <CartItem
        item={{
          cartId: 'cart-1',
          id: 'product-1',
          nombre: 'Arroz',
          precioVenta: 100,
          cantidad: 1,
          stock: 24,
          unidadId: 'unit-each',
          unidad: { simbolo: 'u' },
          unidadesDisponibles: [
            { unidadId: 'unit-each', nombre: 'Unidad', simbolo: 'u', factorAStock: '1' },
            { unidadId: 'unit-box', nombre: 'Caja', simbolo: 'cj', factorAStock: '12' },
          ],
        }}
        onUpdateQuantity={vi.fn()}
        onUpdatePrice={vi.fn()}
        onUpdateUnit={onUpdateUnit}
        onRemove={vi.fn()}
      />,
    );

    const selector = screen.getByRole('combobox', { name: 'Unidad de Arroz' });
    expect(screen.getByRole('option', { name: /Caja \(cj; factor de stock: 12\)/i })).toBeInTheDocument();
    fireEvent.change(selector, { target: { value: 'unit-box' } });

    expect(onUpdateUnit).toHaveBeenCalledWith('cart-1', 'unit-box');
  });
});
