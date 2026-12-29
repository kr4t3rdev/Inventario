import React from 'react'
import { Prisma } from '@/generated/prisma/browser'
import { render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/features/admin', () => ({
  getAdminTenantsAction: vi.fn(),
  getAdminFinanceAction: vi.fn(),
  getAdminSystemHealthAction: vi.fn(),
}))

import {
  getAdminFinanceAction, getAdminSystemHealthAction, getAdminTenantsAction,
} from '@/features/admin'
import AdminDashboardPage from './page'
import FinanzasPage from './finanzas/page'
import SistemaPage from './sistema/page'

// One company = one tenant in this synthetic dataset. These are presentation
// scenarios, not a claim that the global page supports tenant filters.
const companies = [
  { tenantId: 'uat-a', nombre: 'UAT Empresa A', totalUsers: 2, plan: 'Profesional', licenseActive: true,
    products: 2, services: 0, expenses: 1, receivables: 1, payables: 0, nominal: 1200 },
  { tenantId: 'uat-b', nombre: 'UAT Empresa B', totalUsers: 1, plan: 'Empresarial', licenseActive: true,
    products: 1, services: 2, expenses: 3, receivables: 2, payables: 1, nominal: 450 },
  { tenantId: 'uat-c', nombre: 'UAT Empresa C', totalUsers: 0, plan: 'Profesional', licenseActive: true,
    products: 0, services: 0, expenses: 0, receivables: 0, payables: 0, nominal: 0 },
]

function finance(rows: typeof companies) {
  const sum = (key: 'products'|'services'|'expenses'|'receivables'|'payables'|'nominal') =>
    rows.reduce((acc, row) => acc + row[key], 0)
  return {
    tenantCount: rows.length,
    revenue: {
      totalVentas: sum('products'), totalVentasServicios: sum('services'),
      // Nominal input deliberately lacks currency/valuation evidence.
      totalVentasMonto: sum('nominal'), totalServiciosMonto: 0, totalIngresos: sum('nominal'),
    },
    gastos: { totalGastos: sum('expenses'), totalMonto: sum('nominal') },
    cuentasPorCobrar: { total: sum('receivables'), saldoPendiente: sum('nominal') },
    cuentasPorPagar: { total: sum('payables'), saldoPendiente: new Prisma.Decimal(sum('nominal')) },
    revenueTrend: [],
    revenueComparison: { current7DaysRevenue: 0, previous7DaysRevenue: 0 },
  }
}
const health = {
  // Platform scope is broader than the three eligible company records.
  users: { total: 37, byRole: [] }, tenants: { total: 9 }, sessions: { active: 19 },
  licenses: { total: 3, active: 3, expiringSoon: 1 }, usersTrend: [],
  usersComparison: { current7DaysUsers: 0, previous7DaysUsers: 0 },
}
const card = (title: string) =>
  within(screen.getByText(title).closest('[data-slot="card"]') as HTMLElement)

describe('UAT sintético de presentación: empresa / tenant / global', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('sin muestra sintética')))
  })
  afterEach(() => vi.unstubAllGlobals())

  it.each(companies)('UAT empresa $nombre: conserva registros y no inventa valoración', async company => {
    vi.mocked(getAdminFinanceAction).mockResolvedValue({ success: true, data: finance([company]) })
    render(<FinanzasPage />)
    await screen.findByText(`${company.products + company.services} registros de venta`)
    expect(card('Registros de gasto').getByText(`${company.expenses} registros`)).toBeInTheDocument()
    expect(card('Empresas con alguna licencia no demo').getByText('1')).toBeInTheDocument()
    expect(card('Resultado contable').getByText('No disponible')).toBeInTheDocument()
    expect(screen.getByText(/no identifica moneda ni unidad/i)).toBeInTheDocument()
    expect(screen.getByText(/no acredita transacciones confirmadas ni cobros/i)).toBeInTheDocument()
    expect(screen.queryByText(/\$[0-9]/)).not.toBeInTheDocument()
  })

  it('UAT tenants A/B/C: anuncia empresas y conteos distintos por registro; global suma sólo filas', async () => {
    vi.mocked(getAdminTenantsAction).mockResolvedValue({ success: true, data: companies })
    vi.mocked(getAdminSystemHealthAction).mockResolvedValue({ success: true, data: health })
    vi.mocked(getAdminFinanceAction).mockResolvedValue({ success: true, data: finance(companies) })
    render(<AdminDashboardPage />)
    await screen.findByText('UAT Empresa C')
    for (const company of companies) {
      const row = within(screen.getByText(company.nombre).parentElement!)
      expect(row.getByText(`${company.totalUsers} ${company.totalUsers === 1 ? 'membresía registrada' : 'membresías registradas'}`)).toBeInTheDocument()
      expect(row.getByText(`${company.plan} · licencia no demo vigente`)).toBeInTheDocument()
    }
    expect(screen.getByText('5 registros de venta')).toBeInTheDocument()
    expect(screen.getByText('4 registros de gasto')).toBeInTheDocument()
    expect(screen.getByText(/sin período delimitado ni recuento de documentos únicos/i)).toBeInTheDocument()
    expect(screen.getByText(/no acredita transacciones confirmadas ni cobros/i)).toBeInTheDocument()
  })

  it('UAT global: si falta una lectura, conserva lista y salud sin convertirla en cero', async () => {
    vi.mocked(getAdminTenantsAction).mockResolvedValue({ success: true, data: companies })
    vi.mocked(getAdminSystemHealthAction).mockResolvedValue({ success: true, data: health })
    vi.mocked(getAdminFinanceAction).mockResolvedValue({
      success: false, error: { code: 'INTERNAL_ERROR', message: 'Lectura sintética no disponible' },
    })
    render(<AdminDashboardPage />)
    await screen.findByText('UAT Empresa C')
    await waitFor(() => expect(screen.getByText(/Finanzas: no disponible/i)).toBeInTheDocument())
    expect(screen.getByText('UAT Empresa A')).toBeInTheDocument()
    expect(screen.getByText('UAT Empresa B')).toBeInTheDocument()
    expect(screen.getByText(/Salud: última lectura recibida/i)).toBeInTheDocument()
    expect(screen.queryByText('0 registros de venta')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Actualizar' })).toBeEnabled()
  })

  it('UAT: conserva la misma lectura financiera y sanitaria entre vistas sin equiparar poblaciones', async () => {
    vi.mocked(getAdminTenantsAction).mockResolvedValue({ success: true, data: companies })
    vi.mocked(getAdminFinanceAction).mockResolvedValue({ success: true, data: finance(companies) })
    vi.mocked(getAdminSystemHealthAction).mockResolvedValue({ success: true, data: health })
    const home = render(<AdminDashboardPage />)
    await waitFor(() => {
      expect(screen.getByText('5 registros de venta')).toBeInTheDocument()
      expect(screen.getByText('4 registros de gasto')).toBeInTheDocument()
      expect(screen.getByText('37')).toBeInTheDocument()
      expect(screen.getByText('19')).toBeInTheDocument()
      expect(screen.getByText('0 membresías registradas')).toBeInTheDocument()
    })
    home.unmount()

    const financial = render(<FinanzasPage />)
    await waitFor(() => {
      expect(screen.getByText('5 registros de venta')).toBeInTheDocument()
      expect(card('Registros de gasto').getByText('4 registros')).toBeInTheDocument()
      expect(card('Empresas con alguna licencia no demo').getByText('3')).toBeInTheDocument()
      expect(card('Resultado contable').getByText('No disponible')).toBeInTheDocument()
    })
    financial.unmount()

    render(<SistemaPage />)
    await waitFor(() => {
      expect(screen.getByText('37')).toBeInTheDocument()
      expect(screen.getByText('19')).toBeInTheDocument()
      expect(screen.getByText('Fuente: métricas internas de uso de la plataforma')).toBeInTheDocument()
      expect(screen.getByText('Disponibilidad externa: no medida')).toBeInTheDocument()
    })
  })

  it('UAT: cero financiero acreditado y salud desconocida no significan ausencia global', async () => {
    vi.mocked(getAdminTenantsAction).mockResolvedValue({ success: true, data: [companies[2]] })
    vi.mocked(getAdminFinanceAction).mockResolvedValue({ success: true, data: finance([companies[2]]) })
    vi.mocked(getAdminSystemHealthAction).mockResolvedValue({
      success: false, error: { code: 'INTERNAL_ERROR', message: 'Lectura sintética no disponible' },
    })
    const home = render(<AdminDashboardPage />)
    await waitFor(() => {
      expect(screen.getByText('0 registros de venta')).toBeInTheDocument()
      expect(screen.getByText('0 membresías registradas')).toBeInTheDocument()
      expect(screen.getByText(/Salud: no disponible/i)).toBeInTheDocument()
      expect(screen.queryByText('El sistema funciona con normalidad')).not.toBeInTheDocument()
    })
    home.unmount()
    const financial = render(<FinanzasPage />)
    await waitFor(() => {
      expect(screen.getByText('0 registros de venta')).toBeInTheDocument()
      expect(card('Resultado contable').getByText('No disponible')).toBeInTheDocument()
    })
    financial.unmount()
    render(<SistemaPage />)
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudieron cargar')
    expect(screen.queryAllByText('0')).toHaveLength(0)
  })
})
