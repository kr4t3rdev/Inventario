import React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { contratoSchema, contratoUpdateSchema } from '../../schemas'
const calls = vi.hoisted(() => ({ create: vi.fn(), update: vi.fn() }))
vi.mock('@/features/contratos', () => ({ createContratoAction: calls.create, updateContratoAction: calls.update }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@/features/clientes/hooks/use-clientes', () => ({ useClientes: () => ({ clientes: [] }) }))
vi.mock('@/features/vendors/hooks/use-vendors', () => ({ useVendors: () => ({ vendors: [] }) }))
vi.mock('@/components/ui/select', () => ({
  Select: ({ children, value, onValueChange }: any) => <select value={value} onChange={e => onValueChange(e.target.value)}><option value="" />{children}</select>,
  SelectContent: ({ children }: any) => <>{children}</>,
  SelectGroup: ({ children }: any) => <>{children}</>,
  SelectItem: ({ children, value }: any) => <option value={value}>{children}</option>,
  SelectLabel: () => null, SelectTrigger: () => null, SelectValue: () => null, SelectSeparator: () => null,
}))
import { ContratoForm } from '../contrato-form'
const props = { initialClientes: [{ clienteId: 'client', nombre: 'Cliente', empresa: 'A' }], initialVendors: [{ vendorId: 'vendor', nombre: 'Proveedor' }], initialTiposCustom: [] }
const initial = { contratoId: 'contract', tipo: 'OTRO', fechaInicio: '2026-12-01T00:00:00.000Z', fechaFin: '2026-12-31T00:00:00.000Z', monto: null, moneda: 'CUP', esMultiMoneda: false, clienteId: 'client', vendorId: null, numeroContratoClienteProveedor: null, observaciones: 'antes', condiciones: null }
describe('R28 contract form', () => {
  beforeEach(() => { vi.clearAllMocks(); calls.create.mockResolvedValue({ success: true }); calls.update.mockResolvedValue({ success: true }) })
  it('#189 ordinary form amount matches server schema', async () => {
    const { container } = render(<ContratoForm {...props} />)
    fireEvent.change(screen.getByLabelText(/Fecha de Inicio/i), { target: { value: '2026-12-01' } })
    fireEvent.change(screen.getByLabelText(/Monto del Contrato|Monto/i), { target: { value: '125.50' } })
    const picks = container.querySelectorAll('select')
    fireEvent.change(picks[2], { target: { value: 'client' } })
    fireEvent.submit(container.querySelector('form')!)
    await waitFor(() => expect(calls.create).toHaveBeenCalledOnce())
    expect(contratoSchema.safeParse(calls.create.mock.calls[0][0]).success).toBe(true)
    expect(calls.create.mock.calls[0][0].monto).toBe('125.50')
  })
  it('#190 switching party and clearing end sends explicit null', async () => {
    const { container } = render(<ContratoForm {...props} initialData={initial} isUpdate />)
    const selects = container.querySelectorAll('select')
    fireEvent.change(selects[3], { target: { value: 'vendor' } })
    fireEvent.change(screen.getByLabelText(/Fecha de Fin/i), { target: { value: '' } })
    fireEvent.submit(container.querySelector('form')!)
    await waitFor(() => expect(calls.update).toHaveBeenCalledOnce())
    const payload = calls.update.mock.calls[0][0]
    expect(contratoUpdateSchema.safeParse(payload).success).toBe(true)
    expect(payload).toMatchObject({ clienteId: null, vendorId: 'vendor', fechaFin: null })
  })
})
