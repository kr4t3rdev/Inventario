import React from 'react'
import { Prisma } from '@/generated/prisma/browser'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'

vi.mock('@/features/admin', () => ({
  getAdminFinanceAction: vi.fn(),
}))

import { getAdminFinanceAction } from '@/features/admin'
import FinanzasPage from './page'

const mockFinanceData = {
  tenantCount: 7,
  revenue: {
    totalVentas: 2,
    totalVentasMonto: 1500,
    totalVentasServicios: 1,
    totalServiciosMonto: 500,
    totalIngresos: 2000,
  },
  gastos: { totalGastos: 3, totalMonto: 700 },
  cuentasPorCobrar: { total: 4, saldoPendiente: 800 },
  cuentasPorPagar: { total: 5, saldoPendiente: new Prisma.Decimal(900) },
  revenueTrend: [],
  revenueComparison: { current7DaysRevenue: 0, previous7DaysRevenue: 0 },
}

describe('/admin/finanzas page', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getAdminFinanceAction).mockResolvedValue({
      success: true,
      data: mockFinanceData,
    })
  })

  it('consume la Server Action y conserva los conteos documentales sin asumir valoración', async () => {
    render(<FinanzasPage />)

    await waitFor(() => {
      expect(getAdminFinanceAction).toHaveBeenCalledTimes(1)
      expect(screen.getByText('4 cuentas')).toBeInTheDocument()
    })

    expect(screen.getByText('Finanzas Globales')).toBeInTheDocument()
    expect(screen.getByText('Registros de venta')).toBeInTheDocument()
    expect(screen.getByText('Registros de gasto')).toBeInTheDocument()
    expect(screen.getByText('Resultado contable')).toBeInTheDocument()
    expect(screen.getByText('Empresas con alguna licencia no demo')).toBeInTheDocument()
    expect(screen.getByText('Desglose de ventas')).toBeInTheDocument()
    expect(screen.getByText('Cuentas por Cobrar / Pagar')).toBeInTheDocument()
    expect(screen.getByText('3 registros de venta')).toBeInTheDocument()
    expect(screen.getByText('2 registros')).toBeInTheDocument()
    expect(screen.getByText('1 registro')).toBeInTheDocument()
    expect(screen.getByText('3 registros')).toBeInTheDocument()
    expect(screen.getByText('4 cuentas')).toBeInTheDocument()
    expect(screen.getByText('5 cuentas')).toBeInTheDocument()
    expect(screen.getByText('7')).toBeInTheDocument()
  })

  it('acota los conteos a registros y no a documentos únicos o transacciones confirmadas', async () => {
    render(<FinanzasPage />)
    await waitFor(() => expect(screen.getByText('4 cuentas')).toBeInTheDocument())
    expect(screen.getByText(/conteos de filas en empresas con alguna licencia no demo/i)).toBeInTheDocument()
    expect(screen.getByText(/sin período delimitado ni recuento de documentos únicos/i)).toBeInTheDocument()
    expect(screen.getByText(/no acredita transacciones confirmadas ni cobros/i)).toBeInTheDocument()
    expect(screen.getByText('3 registros de venta')).toBeInTheDocument()
    expect(screen.getByText('2 registros')).toBeInTheDocument()
    expect(screen.getByText('1 registro')).toBeInTheDocument()
    expect(screen.getByText('3 registros')).toBeInTheDocument()
    expect(screen.getByText('5 cuentas')).toBeInTheDocument()
    expect(screen.getAllByText('No disponible')).toHaveLength(7)
    expect(screen.queryByText('Documentos de venta')).not.toBeInTheDocument()
  })

  it('no rotula sumas sin moneda y unidad como cobros, ganancia o importes valorados', async () => {
    render(<FinanzasPage />)
    await waitFor(() => expect(screen.getByText('4 cuentas')).toBeInTheDocument())
    expect(screen.getByText(/la fuente no identifica moneda ni unidad/i)).toBeInTheDocument()
    expect(screen.getByText('Resultado contable')).toBeInTheDocument()
    expect(screen.getAllByText('No disponible')).toHaveLength(7)
    expect(screen.queryByText('Ganancia')).not.toBeInTheDocument()
    expect(screen.queryByText('Pérdida')).not.toBeInTheDocument()
    expect(screen.queryByText(/\$[0-9]/)).not.toBeInTheDocument()
    expect(screen.queryByText('Empresas reales con licencia paga')).not.toBeInTheDocument()
  })
})
