import React from 'react'
import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { BackupHistoryTable } from '../components/backup-history-table'
import type { BackupLogRow } from '../hooks/use-backups'

const record: BackupLogRow = {
  backupLogId: 'fixture-1', type: 'full', tenantId: null, status: 'completed',
  fileUrl: null, fileName: null, fileSize: null, errorMessage: null,
  startedAt: new Date('2026-01-01T00:00:00Z'),
  completedAt: new Date('2026-01-01T00:05:00Z'),
  createdAt: new Date('2026-01-01T00:00:00Z'), createdBy: 'fixture',
}
const handlers = {
  onDelete: vi.fn(), onDownload: vi.fn(), onRestore: vi.fn(), onRefresh: vi.fn(),
  typeFilter: '', statusFilter: '', onTypeFilterChange: vi.fn(), onStatusFilterChange: vi.fn(),
}

describe('BackupHistoryTable: alcance de la consulta', () => {
  it('distingue filas visibles y total de una consulta filtrada', () => {
    render(<BackupHistoryTable logs={[record]} total={51} isLoading={false} {...handlers} statusFilter="completed" />)
    expect(screen.getByText('1 de 51 registros en esta consulta')).toBeInTheDocument()
    expect(screen.getByText('La vista muestra un subconjunto de los resultados')).toBeInTheDocument()
  })

  it('conserva filas previas durante carga sin rotularlas como resultado del filtro nuevo', () => {
    render(<BackupHistoryTable logs={[record]} total={51} isLoading {...handlers} statusFilter="failed" />)
    expect(screen.getByText('Actualizando consulta; mostrando resultados anteriores')).toBeInTheDocument()
    expect(screen.queryByText('1 de 51 registros en esta consulta')).not.toBeInTheDocument()
    expect(screen.queryByText('51 registros')).not.toBeInTheDocument()
  })

  it('distingue carga inicial de cero confirmado', () => {
    render(<BackupHistoryTable logs={[]} total={0} isLoading {...handlers} />)
    expect(screen.getByText('Actualizando consulta…')).toBeInTheDocument()
    expect(screen.queryByText('0 registros en esta consulta')).not.toBeInTheDocument()
  })

  it('muestra vacío confirmado sin afirmar que no hay copias globales', () => {
    render(<BackupHistoryTable logs={[]} total={0} isLoading={false} {...handlers} />)
    expect(screen.getByText('0 registros en esta consulta')).toBeInTheDocument()
    expect(screen.getByText('No se encontraron copias de seguridad en esta consulta')).toBeInTheDocument()
  })

  it('un registro completado no se presenta como prueba de integridad ni restauración', () => {
    render(<BackupHistoryTable logs={[record]} total={1} isLoading={false} {...handlers} />)
    expect(screen.getAllByText('Completado').length).toBeGreaterThan(0)
    expect(screen.getByText('Fecha de registro')).toBeInTheDocument()
    expect(screen.getByText('Estado registrado; integridad y restauración probada no informadas por esta consulta')).toBeInTheDocument()
    expect(screen.queryByText(/restauración verificada|copia recuperable/i)).not.toBeInTheDocument()
  })

  it('control: muestra el estado recibido de una fila, sin operación', () => {
    render(<BackupHistoryTable logs={[record]} total={1} isLoading={false} {...handlers} />)
    expect(screen.getAllByText('Completado').length).toBeGreaterThan(0)
    expect(screen.queryByText('La vista muestra un subconjunto de los resultados')).not.toBeInTheDocument()
  })
})
