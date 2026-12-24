import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ReporteGeneral } from '../reporte-general';
import { ReportePorCategoria } from '../reporte-por-categoria';
import { ReportePorUbicacion } from '../reporte-por-ubicacion';
import { getValorInventarioFifoAction } from '@/features/reportes-financieros/actions';

vi.mock('@/features/reportes-financieros/actions', () => ({ getValorInventarioFifoAction: vi.fn() }));
vi.mock('@/features/productos/hooks/use-productos', () => ({
  useProductos: () => ({ productos: [{ id: 'p1', nombre: 'Aceite', precioCosto: 100, precioVenta: 200, stock: 2, stockMinimo: 1, categoriaId: 'c1' }], isLoading: false }),
}));
vi.mock('@/features/categorias/hooks/use-categorias', () => ({
  useCategorias: () => ({ categorias: [{ catId: 'c1', nombre: 'Alimentos' }] }),
}));
vi.mock('@/features/almacenes/hooks/use-almacenes', () => ({ useAlmacenes: () => ({ almacenes: [] }) }));
vi.mock('@/features/puntos-venta/hooks/use-puntos-venta', () => ({ usePuntosDeVenta: () => ({ puntosDeVenta: [] }) }));
vi.mock('@/features/productos/actions', () => ({ getStockPorUbicacionAction: vi.fn() }));

describe('R30 #225 current valuation unavailable', () => {
  it.each([ReporteGeneral, ReportePorCategoria, ReportePorUbicacion])(
    'does not substitute a current nominal cost when the valuation is unsupported', async (Report) => {
      vi.mocked(getValorInventarioFifoAction).mockResolvedValue({
        success: false, error: { message: 'No existe evidencia monetaria verificable en CUP', code: 'VALORIZACION_MONEDA_NO_VERIFICABLE' },
      });
      render(<Report />);
      expect(await screen.findByText('No existe evidencia monetaria verificable en CUP')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /csv|pdf/i })).not.toBeInTheDocument();
    },
  );
});
