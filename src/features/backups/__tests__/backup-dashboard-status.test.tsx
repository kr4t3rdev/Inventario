import React from 'react'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../hooks/use-backups', () => ({ useBackups: vi.fn() }))
vi.mock('../hooks/use-backup-plans', () => ({ useBackupPlans: vi.fn() }))
vi.mock('@/features/admin/actions', () => ({
  getAdminTenantsAction: vi.fn().mockResolvedValue({ success: false, error: { message: 'Consulta no incluida' } }),
}))
vi.mock('../actions', () => ({
  createBackupAction: vi.fn(), deleteBackupAction: vi.fn(),
  downloadBackupAction: vi.fn(), restoreBackupAction: vi.fn(),
}))
vi.mock('../actions-plans', () => ({
  createPlanAction: vi.fn(), updatePlanAction: vi.fn(), deletePlanAction: vi.fn(),
}))
vi.mock('../components/backup-trigger-dialog', () => ({
  BackupTriggerDialog: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))
vi.mock('../components/import-backup-dialog', () => ({
  ImportBackupDialog: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))
vi.mock('../components/backup-history-table', () => ({
  BackupHistoryTable: () => <span>Historial simulado</span>,
}))
vi.mock('../components/plan-list', () => ({
  PlanList: () => <span>Planes simulados</span>,
}))
vi.mock('../components/plan-form-dialog', () => ({ PlanFormDialog: () => null }))
vi.mock('../components/restore-dialog', () => ({ RestoreDialog: () => null }))

import { BackupDashboardPage } from '../components/backup-dashboard-page'
import { useBackups } from '../hooks/use-backups'
import { useBackupPlans } from '../hooks/use-backup-plans'

const logs = {
  logs: [], total: 0, isLoading: false, error: null, refresh: vi.fn(),
  typeFilter: '', statusFilter: '', setTypeFilter: vi.fn(), setStatusFilter: vi.fn(),
  createState: { isCreating: false, error: null }, runningIds: [],
  createBackup: vi.fn(), deleteBackup: vi.fn(), downloadBackup: vi.fn(), updateFilters: vi.fn(),
} satisfies ReturnType<typeof useBackups>
const plans = {
  plans: [], isLoading: false, error: null, refresh: vi.fn(),
  actionLoading: false, createPlan: vi.fn(), updatePlan: vi.fn(), deletePlan: vi.fn(),
} satisfies ReturnType<typeof useBackupPlans>
const lastCard = 'Copia completada más reciente en esta vista'
const totalCard = 'Copias en esta consulta'
function card(title: string) {
  return within(screen.getByText(title).closest('[data-slot="card"]') as HTMLElement)
}

describe('BackupDashboardPage: estado de consulta solamente', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(useBackups).mockReturnValue(logs)
    vi.mocked(useBackupPlans).mockReturnValue(plans)
  })

  it('distingue error del historial de cero confirmado y mantiene los planes', () => {
    vi.mocked(useBackups).mockReturnValue({ ...logs, error: 'Error sintético' })
    render(<BackupDashboardPage />)
    expect(screen.getByText('No se pudo consultar el historial')).toBeInTheDocument()
    expect(card(lastCard).getByText('No disponible')).toBeInTheDocument()
    expect(card(totalCard).getByText('No disponible')).toBeInTheDocument()
    expect(card('Planes activos').getByText('0')).toBeInTheDocument()
    expect(screen.queryByText('Historial simulado')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar historial' }))
    expect(logs.refresh).toHaveBeenCalledTimes(1)
  })

  it('marca la carga de ambas fuentes sin afirmar que no existen copias ni planes', () => {
    vi.mocked(useBackups).mockReturnValue({ ...logs, isLoading: true })
    vi.mocked(useBackupPlans).mockReturnValue({ ...plans, isLoading: true })
    render(<BackupDashboardPage />)
    expect(card('Planes activos').getByText('Cargando…')).toBeInTheDocument()
    expect(card(lastCard).getByText('Cargando…')).toBeInTheDocument()
    expect(card(totalCard).getByText('Cargando…')).toBeInTheDocument()
  })

  it('mantiene el historial válido aunque fallen los planes', () => {
    vi.mocked(useBackupPlans).mockReturnValue({ ...plans, error: 'Error sintético' })
    render(<BackupDashboardPage />)
    expect(card('Planes activos').getByText('No disponible')).toBeInTheDocument()
    expect(card(totalCard).getByText('0')).toBeInTheDocument()
    expect(screen.getByText('No se pudieron consultar los planes')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar planes' }))
    expect(plans.refresh).toHaveBeenCalledTimes(1)
  })

  it('control: conserva cero de planes cuando la consulta realmente es vacía', () => {
    render(<BackupDashboardPage />)
    expect(card('Planes activos').getByText('0')).toBeInTheDocument()
    expect(screen.getByText('Historial simulado')).toBeInTheDocument()
  })

  it('muestra cero y ausencia de copias completadas solo tras lecturas exitosas vacías', () => {
    render(<BackupDashboardPage />)
    expect(card(totalCard).getByText('0')).toBeInTheDocument()
    expect(card(lastCard).getByText('Sin copias completadas en esta vista')).toBeInTheDocument()
    expect(card('Planes activos').getByText('0')).toBeInTheDocument()
    expect(screen.getByText('Historial simulado')).toBeInTheDocument()
  })
})
