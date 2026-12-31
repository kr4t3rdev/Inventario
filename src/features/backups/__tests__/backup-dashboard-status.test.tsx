import React from 'react'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../hooks/use-backups', () => ({ useBackups: vi.fn() }))
vi.mock('../hooks/use-backup-plans', () => ({ useBackupPlans: vi.fn() }))
vi.mock('@/features/admin/actions', () => ({
  getAdminTenantsAction: vi.fn(),
}))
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
vi.mock('../components/backup-history-table', () => ({
  BackupHistoryTable: () => <span>Historial simulado</span>,
}))
vi.mock('../components/plan-list', () => ({
  PlanList: () => <span>Planes simulados</span>,
}))
vi.mock('../components/plan-form-dialog', () => ({ PlanFormDialog: ({ onSubmit }: { onSubmit: typeof submitPlan }) => { submitPlan = onSubmit; return null } }))
vi.mock('../components/restore-dialog', () => ({ RestoreDialog: () => null }))

import { getAdminTenantsAction } from '@/features/admin/actions'
import { createPlanAction } from '../actions-plans'
import type { CreatePlanInput } from '../schemas'
import { BackupDashboardPage } from '../components/backup-dashboard-page'
import { useBackups, type BackupLogRow } from '../hooks/use-backups'
import { useBackupPlans } from '../hooks/use-backup-plans'

let submitPlan: ((input: CreatePlanInput) => Promise<unknown>) | undefined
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
    vi.mocked(getAdminTenantsAction).mockReset().mockImplementation(() => new Promise(() => {}))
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

  it('identifica la carga de opciones de empresas sin afirmar vacío', () => {
    render(<BackupDashboardPage />)
    expect(screen.getByText('Cargando opciones de empresas…')).toBeInTheDocument()
    expect(screen.queryByText('No hay empresas disponibles en esta consulta')).not.toBeInTheDocument()
    expect(screen.getByText('Historial simulado')).toBeInTheDocument()
  })

  it('distingue consulta fallida de opciones y conserva el historial', async () => {
    vi.mocked(getAdminTenantsAction).mockResolvedValueOnce({
      success: false, error: { message: 'Detalle sintético no visible' },
    })
    render(<BackupDashboardPage />)
    expect(await screen.findByText('Opciones de empresas no disponibles')).toBeInTheDocument()
    expect(screen.queryByText('Detalle sintético no visible')).not.toBeInTheDocument()
    expect(screen.queryByText('No hay empresas disponibles en esta consulta')).not.toBeInTheDocument()
    expect(screen.getByText('Historial simulado')).toBeInTheDocument()
  })

  it('distingue excepción de lectura de opciones sin bloquear la vista', async () => {
    vi.mocked(getAdminTenantsAction).mockRejectedValueOnce(new Error('Excepción sintética'))
    render(<BackupDashboardPage />)
    expect(await screen.findByText('Opciones de empresas no disponibles')).toBeInTheDocument()
    expect(screen.queryByText('Excepción sintética')).not.toBeInTheDocument()
    expect(screen.queryByText('Cargando opciones de empresas…')).not.toBeInTheDocument()
  })

  it('identifica éxito vacío de opciones sin convertirlo en error', async () => {
    vi.mocked(getAdminTenantsAction).mockResolvedValueOnce({ success: true, data: [] })
    render(<BackupDashboardPage />)
    expect(await screen.findByText('No hay empresas disponibles en esta consulta')).toBeInTheDocument()
    expect(screen.queryByText('Opciones de empresas no disponibles')).not.toBeInTheDocument()
  })

  it('identifica opciones válidas sin iniciar ninguna operación', async () => {
    vi.mocked(getAdminTenantsAction).mockResolvedValueOnce({
      success: true, data: [{ tenantId: 'fixture-1', nombre: 'Empresa sintética' }],
    })
    render(<BackupDashboardPage />)
    expect(await screen.findByText('1 empresa disponible para seleccionar')).toBeInTheDocument()
    expect(screen.queryByText('Opciones de empresas no disponibles')).not.toBeInTheDocument()
  })

  it('propaga una respuesta fallida simulada al formulario sin afirmar éxito', async () => {
    vi.mocked(createPlanAction).mockResolvedValueOnce({
      success: false, error: { message: 'Fallo sintético' },
    })
    render(<BackupDashboardPage />)
    let result: unknown
    await act(async () => {
      result = await submitPlan!({ type: 'full', schedule: 'daily', retention: 7 })
    })
    expect(result).toBe(false)
    expect(plans.refresh).not.toHaveBeenCalled()
  })

  it('propaga una excepción simulada al formulario sin afirmar éxito', async () => {
    vi.mocked(createPlanAction).mockRejectedValueOnce(new Error('Fallo sintético'))
    render(<BackupDashboardPage />)
    let result: unknown
    await act(async () => {
      result = await submitPlan!({ type: 'full', schedule: 'daily', retention: 7 })
    })
    expect(result).toBe(false)
    expect(plans.refresh).not.toHaveBeenCalled()
  })

  it('acota una copia completada a registro y no a evidencia de recuperación', () => {
    const completed: BackupLogRow = {
      backupLogId: 'fixture-completed', type: 'full', tenantId: null, status: 'completed',
      fileUrl: null, fileName: null, fileSize: 1024, errorMessage: null,
      startedAt: new Date('2026-01-01T00:00:00Z'),
      completedAt: new Date('2026-01-01T00:05:00Z'),
      createdAt: new Date('2026-01-01T00:00:00Z'), createdBy: 'fixture',
    }
    vi.mocked(useBackups).mockReturnValue({ ...logs, logs: [completed], total: 1 })
    render(<BackupDashboardPage />)
    expect(card(lastCard).getByText('Fecha de creación del registro')).toBeInTheDocument()
    expect(screen.getByText('La consulta de copias no informa comprobación de integridad ni restauración probada')).toBeInTheDocument()
    expect(screen.queryByText(/restauración verificada|copia recuperable/i)).not.toBeInTheDocument()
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
