import { prisma } from '@/lib/prisma'
import { ActionError } from '@/lib/server-actions'
import { acquireAccountingTenantLock } from '@/features/contabilidad/services/accounting-tenant-lock-service'

/** El borrado físico solo corresponde a fichas sin operaciones vinculadas. */
export async function deleteUnusedEmployee(tenantId: string, empleadoId: string) {
  return prisma.$transaction(async tx => {
    // Mismo orden que generación de nómina: primero la coordinación contable.
    await acquireAccountingTenantLock(tx, tenantId)
    // FOR UPDATE es incompatible con KEY SHARE de inserciones que referencien
    // al empleado. Releemos las dependencias una vez adquirido el lock.
    const rows = await tx.$queryRaw<Array<{ empleadoId: string }>>`
      SELECT "empleadoId" FROM "Empleado"
      WHERE "empleadoId" = ${empleadoId} AND "tenantId" = ${tenantId} FOR UPDATE
    `
    if (!rows.length) throw new ActionError('Empleado no encontrado', 'NOT_FOUND')
    const empleado = await tx.empleado.findFirstOrThrow({
      where: { empleadoId, tenantId },
      select: { _count: { select: {
        PagoSalario: true, ventas: true, attendances: true, workSchedules: true,
        vacationAccruals: true, vacationRequests: true, turnosPos: true,
        ordenesAsignadas: true, gastosEmpleado: true, gastosRecurrentesEmpleado: true,
      } } },
    })
    if (Object.values(empleado._count).some(count => count > 0)) {
      throw new ActionError('El empleado posee historial o dependencias. No se puede eliminar la ficha.', 'EMPLEADO_CON_HISTORIAL')
    }
    await tx.empleado.delete({ where: { empleadoId, tenantId } })
  })
}
