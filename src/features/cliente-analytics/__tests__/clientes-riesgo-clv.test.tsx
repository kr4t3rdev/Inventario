import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
const s = vi.hoisted(() => ({ clv: vi.fn(), riesgo: vi.fn() }));
vi.mock('../actions', () => ({ getTopClientesCLVAction: s.clv, getClientesChurnRiskAction: s.riesgo }));
import { ClientesRiesgoClv } from '../components/clientes-riesgo-clv';

describe('valor histórico y riesgo actual', () => {
  it('CLV está en unidades monetarias, no se divide otra vez; churn conserva estimación actual', async () => {
    s.clv.mockResolvedValue({ success: true, data: [{ clienteId: 'c1', clv: 70, cliente: { nombre: 'Ada' } }] });
    s.riesgo.mockResolvedValue({ success: true, data: [{ clienteId: 'c1', probabilidadChurn: 0.7, cliente: { nombre: 'Ada' } }] });
    render(<ClientesRiesgoClv conChurn />);
    fireEvent.click(screen.getByRole('button', { name: /consultar clv histórico/i }));
    fireEvent.click(screen.getByRole('button', { name: /consultar riesgo estimado/i }));
    expect(await screen.findByText(/Ada · 70,00/)).toBeInTheDocument();
    expect(await screen.findByText(/Ada · 70%/)).toBeInTheDocument();
    expect(screen.getByText(/Serie histórica no disponible/i)).toBeInTheDocument();
    expect(s.clv).toHaveBeenCalledWith({ topN: 10 });
    expect(s.riesgo).toHaveBeenCalledWith({ riesgo: 'medio' });
  });
  it('licencia sin churn no monta consulta ni muestra ceros', () => {
    render(<ClientesRiesgoClv conChurn={false} />);
    expect(screen.getByRole('button', { name: /consultar clv histórico/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /riesgo/i })).not.toBeInTheDocument();
  });
});
