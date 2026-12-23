import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
const s = vi.hoisted(() => ({ rfm: vi.fn(), cohortes: vi.fn() }));
vi.mock('../actions', () => ({ getSegmentoDistribucionAction: s.rfm, getCohortesAction: s.cohortes }));
import { AnaliticaFidelizacion } from '../components/analitica-fidelizacion';

describe('analítica de fidelización', () => {
  it('muestra conteos persistidos reales y diferencia las cohortes inmaduras de cero', async () => {
    s.rfm.mockResolvedValue({ success: true, data: [{ segmento: 'Loyal', count: 4 }] });
    s.cohortes.mockResolvedValue({ success: true, data: [{ cohorteId: 'c1', periodo: '2026-Q2',
      canalAdquisicion: null, totalClientes: 8, retencionMes1: 25, retencionMes2: 0, retencionMes3: null }] });
    render(<AnaliticaFidelizacion />);
    fireEvent.click(screen.getByRole('button', { name: /consultar distribución rfm/i }));
    fireEvent.click(screen.getByRole('button', { name: /consultar cohortes/i }));
    expect(await screen.findByText('Loyal: 4')).toBeInTheDocument();
    expect(await screen.findByText(/2026-Q2/)).toHaveTextContent('Todos los canales');
    expect(screen.getByText(/Mes 1: 25%/)).toBeInTheDocument();
    expect(screen.getByText(/Mes 2: 0%/)).toBeInTheDocument();
    expect(screen.getByText(/Mes 3: Sin dato observable/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /ejecutar|programar|recalcular/i })).not.toBeInTheDocument();
  });

  it('error de licencia y ausencia de segmento no son lo mismo', async () => {
    s.rfm.mockResolvedValue({ success: false, error: { code: 'FEATURE_NOT_AVAILABLE', message: 'Sin licencia RFM' } });
    s.cohortes.mockResolvedValue({ success: true, data: [] });
    render(<AnaliticaFidelizacion />);
    fireEvent.click(screen.getByRole('button', { name: /consultar distribución rfm/i }));
    fireEvent.click(screen.getByRole('button', { name: /consultar cohortes/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Sin licencia RFM');
    expect(screen.queryByText('No hay segmentos calculados.')).not.toBeInTheDocument();
    expect(await screen.findByText('No hay cohortes calculadas.')).toBeInTheDocument();
  });
});
