import React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { PlanList } from '../components/plan-list'
import type { BackupPlanRow } from '../hooks/use-backup-plans'

const plan: BackupPlanRow = {
  backupPlanId: 'plan-fixture', type: 'full', tenantId: null,
  schedule: 'daily', enabled: true, retention: 7,
  lastRunAt: new Date('2026-01-01T12:00:00Z'),
  nextRunAt: new Date('2026-01-02T12:00:00Z'),
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-01T00:00:00Z'), createdBy: 'fixture',
}
const handlers = { onToggle: vi.fn(), onDelete: vi.fn(), onCreateNew: vi.fn() }

describe('PlanList: presentación de configuración y fechas registradas', () => {
  it('distingue horario configurado y fechas de registro de la zona de ejecución no informada', () => {
    render(<PlanList plans={[plan]} isLoading={false} {...handlers} />)
    expect(screen.getByText('Habilitado')).toBeInTheDocument()
    expect(screen.getByText('Horario configurado:')).toBeInTheDocument()
    expect(screen.getByText('Diario (2 AM)')).toBeInTheDocument()
    expect(screen.getByText('Zona de ejecución: no informada')).toBeInTheDocument()
    expect(screen.getByText('Fechas en la zona horaria del navegador')).toBeInTheDocument()
    expect(screen.getByText(/Última fecha registrada: .*2026/)).toBeInTheDocument()
    expect(screen.getByText(/Próxima fecha registrada: .*2026/)).toBeInTheDocument()
  })

  it('un plan deshabilitado puede conservar fecha registrada sin prometer ejecución', () => {
    render(<PlanList plans={[{ ...plan, enabled: false }]} isLoading={false} {...handlers} />)
    expect(screen.getByText('Deshabilitado')).toBeInTheDocument()
    expect(screen.getByText(/Próxima fecha registrada: .*2026/)).toBeInTheDocument()
    expect(screen.getByText('Plan deshabilitado: la fecha registrada no garantiza ejecución')).toBeInTheDocument()
    expect(screen.getByRole('switch')).toHaveAttribute('aria-checked', 'false')
  })

  it('muestra fecha nula e inválida como no informada', () => {
    render(<PlanList plans={[{ ...plan, lastRunAt: null, nextRunAt: new Date('invalid') }]}
      isLoading={false} {...handlers} />)
    expect(screen.getByText('Última fecha registrada: No informada')).toBeInTheDocument()
    expect(screen.getByText('Próxima fecha registrada: No informada')).toBeInTheDocument()
    expect(screen.queryByText(/invalid date|fecha inválida/i)).not.toBeInTheDocument()
  })

  it('muestra la reserva privada registrada y bloquea modificaciones mientras persiste', () => {
    render(<PlanList plans={[{ ...plan, privateClaimedAt: new Date('2026-01-01T13:00:00Z') }]}
      isLoading={false} {...handlers} />)
    expect(screen.getByText(/Reserva privada desde .*2026.*requiere revisión si persiste/)).toBeInTheDocument()
    expect(screen.getByRole('switch')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Eliminar plan' })).toBeDisabled()
  })

  it('control: conserva horario, retención y habilitación configurados sin acciones', () => {
    render(<PlanList plans={[plan]} isLoading={false} {...handlers} />)
    expect(screen.getByText('Diario (2 AM)')).toBeInTheDocument()
    expect(screen.getByText('7 días')).toBeInTheDocument()
    expect(screen.getByRole('switch')).toHaveAttribute('aria-checked', 'true')
    expect(handlers.onToggle).not.toHaveBeenCalled()
    expect(handlers.onDelete).not.toHaveBeenCalled()
    expect(handlers.onCreateNew).not.toHaveBeenCalled()
  })

  it('confirms stopped executors before sending the exact global reserve date', async () => {
    const claimAt = new Date('2026-01-01T13:00:00Z')
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const onReconcile = vi.fn(async () => true)
    try {
      render(<PlanList plans={[{ ...plan, privateClaimedAt: claimAt }]}
        isLoading={false} {...handlers} onReconcile={onReconcile} />)
      const button = screen.getByRole('button', { name: 'Reconciliar reserva' })
      fireEvent.click(button)
      expect(onReconcile).not.toHaveBeenCalled()
      confirm.mockReturnValue(true)
      fireEvent.click(button)
      await waitFor(() => expect(onReconcile).toHaveBeenCalledWith({
        planId: plan.backupPlanId, claimedAt: claimAt.toISOString(), quiesced: true,
      }))
      expect(screen.getByRole('switch')).toBeDisabled()
    } finally {
      confirm.mockRestore()
    }
  })

  it('does not expose reconciliation for tenant or unreserved plans', () => {
    render(<PlanList plans={[plan, { ...plan, backupPlanId: 'tenant-fixture',
      type: 'tenant', tenantId: 'tenant-fixture', privateClaimedAt: new Date() }]}
      isLoading={false} {...handlers} onReconcile={vi.fn()} />)
    expect(screen.queryByRole('button', { name: 'Reconciliar reserva' })).not.toBeInTheDocument()
  })
})
