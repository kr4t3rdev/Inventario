import { randomUUID } from 'node:crypto'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { prisma } from '@/lib/prisma'
import type { AuthenticatedUser } from '@/lib/auth-middleware'
import { withTestTenant } from '@/lib/db/tenant-context'
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs'
import { getComisionEmpleado } from '../services/comision-service'
import { updateComisionEmpleadoAction } from '../actions-comisiones'
import { calculateNominaAction, deleteEmpleadoAction } from '../actions'
import { calculateNominaHandler } from '../api/nomina'
import { AuditLogService } from '@/lib/services/audit-log-service'

assertDisposableDatabase(process.env)
const auth = vi.hoisted(() => ({ user: null as AuthenticatedUser | null }))
vi.mock('@/lib/server-actions/get-current-user', () => ({ getCurrentUser: async () => auth.user }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

const prefix = `r28-employment-${randomUUID()}`
let tenantId: string
let userId: string
let pvId: string
let employeeId: string
const scoped = <T>(fn: () => Promise<T>) => withTestTenant(tenantId, fn)
async function createEmployee(fechaContratacion = new Date('2026-01-01')) {
  return (await prisma.empleado.create({ data: {
    tenantId, nombre: randomUUID(), apellido: 'R28', cargo: 'QA', salarioBases: 100,
    fechaContratacion, comisionPct: 10, metaMensual: 100,
  } })).empleadoId
}

beforeAll(async () => {
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"
  `
  assertDisposableDatabaseIdentity(identity, process.env)
  tenantId = (await prisma.tenant.create({ data: { nombre: prefix, slug: prefix } })).tenantId
  userId = (await prisma.user.create({ data: { name: prefix, email: prefix + '@test.invalid', password: 'synthetic-fixture' } })).userId
  auth.user = {
    userId, tenantId, name: prefix, email: prefix + '@test.invalid', role: 'admin', tenantRole: 'manager',
    isActive: true, planFeatures: { empleados: true, nomina: true },
  }
  pvId = (await prisma.puntoDeVenta.create({ data: { tenantId, nombre: prefix } })).pvId
  employeeId = await createEmployee()
})

afterAll(async () => {
  if (tenantId) {
    await prisma.auditLog.deleteMany({ where: { usuarioId: userId } })
    await prisma.reconciliacionGasto.deleteMany({ where: { tenantId } })
    await prisma.pagosalario.deleteMany({ where: { tenantId } })
    await prisma.devolucionVenta.deleteMany({ where: { tenantId } })
    await prisma.venta.deleteMany({ where: { tenantId } })
    await prisma.empleado.deleteMany({ where: { tenantId } })
    await prisma.tipoPago.deleteMany({ where: { tenantId } })
    await prisma.cuentaBancaria.deleteMany({ where: { tenantId } })
    await prisma.puntoDeVenta.deleteMany({ where: { tenantId } })
    await prisma.tenant.delete({ where: { tenantId } })
    await prisma.user.delete({ where: { userId } })
  }
  auth.user = null
  await prisma.$disconnect()
})

it('#183 una devolución de febrero reduce la comisión del vendedor de la venta de enero', async () => {
  const january = new Date('2026-01-01'), januaryEnd = new Date('2026-01-31T23:59:59.999Z')
  const february = new Date('2026-02-01'), februaryEnd = new Date('2026-02-28T23:59:59.999Z')
  const old = await prisma.venta.create({ data: {
    tenantId, empleadoId: employeeId, puntoDeVentaId: pvId, cantidad: 1, total: 100, estado: 'FACTURADA', createdAt: january,
  } })
  await prisma.venta.create({ data: {
    tenantId, empleadoId: employeeId, puntoDeVentaId: pvId, cantidad: 1, total: 200, estado: 'ENTREGADA', createdAt: february,
  } })
  await prisma.devolucionVenta.create({ data: {
    tenantId, ventaId: old.ventaId, estado: 'REGISTRADA', subtotal: 100, descuento: 0, total: 100,
    createdById: userId, createdAt: february,
  } })
  const base = { tenantId, empleadoId: employeeId, comisionPct: 10 }
  const januaryReport = await getComisionEmpleado({ ...base, desde: january, hasta: januaryEnd })
  const februaryReport = await getComisionEmpleado({ ...base, desde: february, hasta: februaryEnd })
  expect(januaryReport).toMatchObject({ baseNeta: 0, comisionCalculada: 0 })
  expect(februaryReport).toMatchObject({ baseNeta: 200, comisionCalculada: 20 })
})

it('#184 rollback de la configuración si falla la escritura de auditoría', async () => {
  const hook = vi.spyOn(AuditLogService, 'logStrict').mockRejectedValueOnce(new Error('R28 audit failpoint'))
  try {
    const result = await scoped(() => updateComisionEmpleadoAction({ empleadoId: employeeId, comisionPct: 20, metaMensual: 200 }))
    expect(result.success).toBe(false)
    expect(await prisma.empleado.findUniqueOrThrow({ where: { empleadoId: employeeId } })).toMatchObject({ comisionPct: 10, metaMensual: 100 })
  } finally {
    hook.mockRestore()
  }
})

it('#185 borrar empleado con nómina pagada no elimina ninguna evidencia financiera', async () => {
  const empleadoId = await createEmployee()
  const payroll = await prisma.pagosalario.create({ data: { tenantId, empleadoId, salario: 100, periodo: '2026-01' } })
  const bank = await prisma.cuentaBancaria.create({ data: {
    tenantId, nombreBanco: prefix, numeroCuenta: randomUUID(), tipoCuenta: 'CORRIENTE', moneda: 'CUP', saldo: 900,
  } })
  const type = await prisma.tipoPago.create({ data: { tenantId, nombre: randomUUID(), requiereCuenta: false } })
  const payment = await prisma.reconciliacionGasto.create({ data: {
    tenantId, tipoGasto: 'salario', referenciaId: payroll.pgId, pgId: payroll.pgId, cuentaId: bank.cuentaId,
    tipoPagoId: type.tipoId, monto: 100, moneda: 'CUP', estado: 'PAGADA',
    descripcion: 'QA salario pagado', reconciliadoPor: userId, isReconciliada: true,
  } })
  const result = await scoped(() => deleteEmpleadoAction(empleadoId))
  expect(result.success).toBe(false)
  expect(await prisma.empleado.findUnique({ where: { empleadoId } })).not.toBeNull()
  expect(await prisma.pagosalario.findUnique({ where: { pgId: payroll.pgId } })).not.toBeNull()
  expect(await prisma.reconciliacionGasto.findUnique({ where: { reconciliacionId: payment.reconciliacionId } })).toMatchObject({ pgId: payroll.pgId })
  expect(Number((await prisma.cuentaBancaria.findUniqueOrThrow({ where: { cuentaId: bank.cuentaId } })).saldo)).toBe(900)
})

it('#185 conserva CRUD de una ficha todavía sin operaciones', async () => {
  const empleadoId = await createEmployee()
  expect((await scoped(() => deleteEmpleadoAction(empleadoId))).success).toBe(true)
  expect(await prisma.empleado.findUnique({ where: { empleadoId } })).toBeNull()
})

it('#186 no crea nómina antes de fechaContratacion en web ni API', async () => {
  const webEmployee = await createEmployee(new Date('2026-12-01'))
  const apiEmployee = await createEmployee(new Date('2026-12-01'))
  const input = { periodo: '2026-11', employeeIds: [webEmployee], includeVacationAccrual: false }
  const web = await scoped(() => calculateNominaAction(input))
  const req = new NextRequest('http://localhost/api/empleados/nomina', {
    method: 'POST', body: JSON.stringify({ ...input, employeeIds: [apiEmployee] }), headers: { 'content-type': 'application/json' },
  })
  const response = await scoped(() => calculateNominaHandler(req, undefined, auth.user!))
  const count = await prisma.pagosalario.count({ where: { tenantId, empleadoId: { in: [webEmployee, apiEmployee] } } })
  expect({ web: web.success, api: response.ok, count }).toEqual({ web: false, api: false, count: 0 })
})

it('#185 serializa borrado con la creación concurrente de historial del empleado', async () => {
  const empleadoId = await createEmployee()
  let deletion!: ReturnType<typeof deleteEmpleadoAction>
  let pgId = ''
  await prisma.$transaction(async tx => {
    pgId = (await tx.pagosalario.create({ data: { tenantId, empleadoId, salario: 100, periodo: '2026-01' } })).pgId
    // El INSERT real mantiene KEY SHARE de la relación mientras el borrado espera.
    deletion = scoped(() => deleteEmpleadoAction(empleadoId))
    for (let attempt = 0; attempt < 200; attempt++) {
      const [waiting] = await prisma.$queryRaw<Array<{ n: bigint }>>`
        SELECT count(*) AS n FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'
          AND (query LIKE '%DELETE FROM%"Empleado"%' OR query LIKE '%"Empleado"%FOR UPDATE%')
      `
      if (Number(waiting.n) > 0) return
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    throw new Error('No llegó el borrado a la barrera de historial concurrente')
  }, { timeout: 8000 })
  expect((await deletion).success).toBe(false)
  expect(await prisma.empleado.findUnique({ where: { empleadoId } })).not.toBeNull()
  expect(await prisma.pagosalario.findUnique({ where: { pgId } })).not.toBeNull()
})
