import React from 'react'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../hooks/use-backups', () => ({ useBackups: vi.fn() }))
vi.mock('../hooks/use-backup-plans', () => ({ useBackupPlans: vi.fn() }))
vi.mock('@/features/admin/actions', () => ({ getAdminTenantsAction: vi.fn() }))
vi.mock('../actions', () => ({
  createBackupAction: vi.fn(), deleteBackupAction: vi.fn(),
  downloadBackupAction: vi.fn(), restoreBackupAction: vi.fn(),
}))
vi.mock('../actions-plans', () => ({
  createPlanAction: vi.fn(), updatePlanAction: vi.fn(), deletePlanAction: vi.fn(), reconcilePlanAction: vi.fn(),
}))
vi.mock('../components/backup-trigger-dialog', () => ({
  BackupTriggerDialog: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))
vi.mock('../components/import-backup-dialog', () => ({
  ImportBackupDialog: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))
vi.mock('../components/plan-form-dialog', () => ({ PlanFormDialog: () => null }))
vi.mock('../components/restore-dialog', () => ({ RestoreDialog: () => null }))

import { getAdminTenantsAction } from '@/features/admin/actions'
import { createBackupAction, deleteBackupAction, downloadBackupAction, restoreBackupAction } from '../actions'
import { createPlanAction, updatePlanAction, deletePlanAction } from '../actions-plans'
import { BackupDashboardPage } from '../components/backup-dashboard-page'
import { useBackups, type BackupLogRow } from '../hooks/use-backups'
import { useBackupPlans, type BackupPlanRow } from '../hooks/use-backup-plans'

// Synthetic presentation records only: no file, DB or restore evidence.
const completed: BackupLogRow = {
  backupLogId: 'qa-completed', type: 'full', tenantId: null, status: 'completed',
  fileUrl: null, fileName: null, fileSize: null, errorMessage: null,
  startedAt: new Date('2026-01-01T00:00:00Z'),
  completedAt: new Date('2026-01-01T00:05:00Z'),
  createdAt: new Date('2026-01-01T00:00:00Z'), createdBy: 'qa-synthetic',
}
const failed: BackupLogRow = {
  ...completed, backupLogId: 'qa-failed', status: 'failed',
  startedAt: new Date('2026-01-02T00:00:00Z'),
  completedAt: null, createdAt: new Date('2026-01-02T00:00:00Z'),
}
const plan: BackupPlanRow = {
  backupPlanId: 'qa-plan', type: 'full', tenantId: null,
  schedule: 'daily', enabled: true, retention: 7,
  lastRunAt: new Date('2026-01-01T12:00:00Z'),
  nextRunAt: new Date('2026-01-02T12:00:00Z'),
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-01T00:00:00Z'), createdBy: 'qa-synthetic',
}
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
const card = (title: string) => within(screen.getByText(title).closest('[data-slot="card"]') as HTMLElement)
const scope = 'La consulta de copias no informa comprobación de integridad ni restauración probada'
const historyScope = 'Estado registrado; integridad y restauración probada no informadas por esta consulta'

describe('UAT sintético de composición: panel, historial y planes', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getAdminTenantsAction).mockResolvedValue({ success: true, data: [] })
    vi.mocked(useBackups).mockReturnValue(logs)
    vi.mocked(useBackupPlans).mockReturnValue(plans)
  })

  afterEach(() => {
    // Only presentation tabs change: never invoke any operation.
    for (const action of [
      createBackupAction, deleteBackupAction, downloadBackupAction, restoreBackupAction,
      createPlanAction, updatePlanAction, deletePlanAction,
      logs.createBackup, logs.deleteBackup, logs.downloadBackup,
      plans.createPlan, plans.updatePlan, plans.deletePlan,
    ]) expect(action).not.toHaveBeenCalled()
  })

  it('conserva el alcance de registros y la retención configurada sin acreditar recuperabilidad', async () => {
    vi.mocked(useBackups).mockReturnValue({ ...logs, logs: [failed, completed], total: 51 })
    vi.mocked(useBackupPlans).mockReturnValue({ ...plans, plans: [plan] })
    render(<BackupDashboardPage />)

    expect(card(totalCard).getByText('51')).toBeInTheDocument()
    expect(card(lastCard).getByText(new Date(completed.createdAt).toLocaleDateString('es-AR'))).toBeInTheDocument()
    expect(card(lastCard).getByText('Fecha de creación del registro')).toBeInTheDocument()
    expect(card('Planes activos').getByText('1')).toBeInTheDocument()
    expect(screen.getByText('2 de 51 registros en esta consulta')).toBeInTheDocument()
    expect(screen.getByText('La vista muestra un subconjunto de los resultados')).toBeInTheDocument()
    expect(screen.getAllByText('Completado').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Fallido').length).toBeGreaterThan(0)
    expect(screen.getByText(scope)).toBeInTheDocument()
    expect(screen.getByText(historyScope)).toBeInTheDocument()
    expect(screen.queryByText(/restauración verificada|copia recuperable/i)).not.toBeInTheDocument()

    await userEvent.setup().click(screen.getByRole('tab', { name: 'Planes' }))
    expect(await screen.findByText('7 días')).toBeInTheDocument()
    expect(screen.getByText('Horario configurado:')).toBeInTheDocument()
    expect(screen.getByText('Zona de ejecución: no informada')).toBeInTheDocument()
    expect(screen.getByText(scope)).toBeInTheDocument()
  })

  it('distingue historial vacío confirmado de una consulta de planes fallida', async () => {
    vi.mocked(useBackupPlans).mockReturnValue({ ...plans, error: 'Consulta sintética fallida' })
    render(<BackupDashboardPage />)
    expect(card(totalCard).getByText('0')).toBeInTheDocument()
    expect(card(lastCard).getByText('Sin copias completadas en esta vista')).toBeInTheDocument()
    expect(card('Planes activos').getByText('No disponible')).toBeInTheDocument()
    expect(screen.getByText('0 registros en esta consulta')).toBeInTheDocument()
    expect(screen.getByText('No se encontraron copias de seguridad en esta consulta')).toBeInTheDocument()
    expect(screen.getByText('No se pudieron consultar los planes')).toBeInTheDocument()
    expect(screen.getByText(scope)).toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('tab', { name: 'Planes' }))
    expect(screen.queryByText('7 días')).not.toBeInTheDocument()
  })

  it('conserva filas anteriores durante carga y fecha registrada de plan deshabilitado', async () => {
    vi.mocked(useBackups).mockReturnValue({ ...logs, logs: [failed, completed], total: 51 })
    vi.mocked(useBackupPlans).mockReturnValue({ ...plans, plans: [{ ...plan, enabled: false }] })
    const view = render(<BackupDashboardPage />)
    expect(screen.getByText('2 de 51 registros en esta consulta')).toBeInTheDocument()
    vi.mocked(useBackups).mockReturnValue({
      ...logs, logs: [failed, completed], total: 51, statusFilter: 'failed', isLoading: true,
    })
    view.rerender(<BackupDashboardPage />)
    expect(card(totalCard).getByText('Cargando…')).toBeInTheDocument()
    expect(card(lastCard).getByText('Cargando…')).toBeInTheDocument()
    expect(screen.getByText('Actualizando consulta; mostrando resultados anteriores')).toBeInTheDocument()
    expect(screen.queryByText('2 de 51 registros en esta consulta')).not.toBeInTheDocument()
    expect(screen.queryByText('0 registros en esta consulta')).not.toBeInTheDocument()
    expect(card('Planes activos').getByText('0')).toBeInTheDocument()

    await userEvent.setup().click(screen.getByRole('tab', { name: 'Planes' }))
    expect(await screen.findByText('Deshabilitado')).toBeInTheDocument()
    expect(screen.getByText('7 días')).toBeInTheDocument()
    expect(screen.getByText(/Próxima fecha registrada: .*2026/)).toBeInTheDocument()
    expect(screen.getByText('Plan deshabilitado: la fecha registrada no garantiza ejecución')).toBeInTheDocument()
  })
})
