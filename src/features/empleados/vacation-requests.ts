import { prisma } from '@/lib/prisma';
import { ActionError } from '@/lib/server-actions/types';
import { acquireAccountingTenantLock } from '@/features/contabilidad/services/accounting-tenant-lock-service';
import type { Prisma } from '@/generated/prisma/client';

export const PENDING_VACATION = ['pending', 'PENDING'];
const ACTIVE_VACATION = [...PENDING_VACATION, 'approved'];
const DAY_MS = 86_400_000;
export class VacationRequestError extends ActionError {
  constructor(message: string, readonly details: Record<string, unknown>) {
    super(message, 'BAD_REQUEST');
  }
}
const include = { employee: { select: { nombre: true, apellido: true, cargo: true,
  vacationDaysAccrued: true, vacationDaysUsed: true, fechaContratacion: true, diasVacacionesAnuales: true } } } as const;

export function canonicalVacation<T extends { status: string }>(row: T): T {
  return { ...row, status: PENDING_VACATION.includes(row.status) ? 'pending' : row.status };
}
export function vacationStatusFilter(status: string) {
  return PENDING_VACATION.includes(status) ? { in: PENDING_VACATION } : status;
}

function civilDate(value: string | Date): Date {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) ||
    (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && date.toISOString().slice(0, 10) !== value)) {
    throw new ActionError('Fecha de vacaciones inválida', 'BAD_REQUEST');
  }
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}
function vacationDates(start: string | Date, end: string | Date) {
  const startDate = civilDate(start), endDate = civilDate(end);
  const daysRequested = (endDate.getTime() - startDate.getTime()) / DAY_MS + 1;
  if (!Number.isSafeInteger(daysRequested) || daysRequested <= 0)
    throw new ActionError('La fecha de fin debe ser igual o posterior a la fecha de inicio', 'BAD_REQUEST');
  return { startDate, endDate, daysRequested };
}

function assertSeniority(hired: Date, start: Date) {
  const cutoff = civilDate(hired);
  const day = cutoff.getUTCDate();
  cutoff.setUTCDate(1);
  cutoff.setUTCMonth(cutoff.getUTCMonth() + 6);
  const maxDay = new Date(Date.UTC(cutoff.getUTCFullYear(), cutoff.getUTCMonth() + 1, 0)).getUTCDate();
  cutoff.setUTCDate(Math.min(day, maxDay));
  if (start < cutoff) {
    const hiredDate = civilDate(hired);
    const months = (start.getUTCFullYear() - hiredDate.getUTCFullYear()) * 12 +
      start.getUTCMonth() - hiredDate.getUTCMonth() - (start.getUTCDate() < hiredDate.getUTCDate() ? 1 : 0);
    throw new VacationRequestError('Antigüedad insuficiente para solicitar vacaciones',
      { mesesAntiguedad: months, mesesRequeridos: 6 });
  }
}

function assertBalance(employee: { vacationDaysAccrued: number; vacationDaysUsed: number; nombre: string;
  apellido: string; diasVacacionesAnuales: number; fechaContratacion: Date }, days: number) {
  const available = employee.vacationDaysAccrued - employee.vacationDaysUsed;
  if (!Number.isFinite(available) || available < days)
    throw new VacationRequestError('Días de vacaciones insuficientes', { available, requested: days,
      empleado: { nombre: employee.nombre, apellido: employee.apellido,
        diasAnualesAsignados: employee.diasVacacionesAnuales, fechaContratacion: employee.fechaContratacion } });
}
async function assertNoOverlap(tx: Prisma.TransactionClient, employeeId: string, startDate: Date, endDate: Date,
  statuses: string[], excluded?: string) {
  const conflict = await tx.vacationRequest.findFirst({ where: {
    employeeId, status: { in: statuses }, startDate: { lte: endDate }, endDate: { gte: startDate },
    ...(excluded ? { requestId: { not: excluded } } : {}),
  }, select: { requestId: true } });
  if (conflict) throw new ActionError('Ya existe una solicitud de vacaciones en este período', 'BAD_REQUEST');
}

export async function createVacationRequest(tenantId: string, input: {
  employeeId: string; startDate: string; endDate: string; reason?: string;
}) {
  const dates = vacationDates(input.startDate, input.endDate);
  return prisma.$transaction(async tx => {
    await acquireAccountingTenantLock(tx, tenantId);
    const employee = await tx.empleado.findFirst({ where: { empleadoId: input.employeeId, tenantId } });
    if (!employee) throw new ActionError('Empleado no encontrado', 'NOT_FOUND');
    if (!employee.fechaContratacion) throw new ActionError('El empleado debe tener fecha de contratación configurada', 'BAD_REQUEST');
    assertSeniority(employee.fechaContratacion, dates.startDate);
    assertBalance(employee, dates.daysRequested);
    await assertNoOverlap(tx, input.employeeId, dates.startDate, dates.endDate, ACTIVE_VACATION);
    return tx.vacationRequest.create({ data: {
      employeeId: input.employeeId, ...dates, status: 'pending', reason: input.reason ?? null,
    }, include });
  });
}

export async function changeVacationRequest(tenantId: string, id: string, status: 'pending' | 'approved' | 'rejected',
  approvedBy?: string) {
  return prisma.$transaction(async tx => {
    await acquireAccountingTenantLock(tx, tenantId);
    const previous = await tx.vacationRequest.findFirst({
      where: { requestId: id, employee: { tenantId } }, include,
    });
    if (!previous) throw new ActionError('Solicitud de vacaciones no encontrada', 'NOT_FOUND');
    const current = canonicalVacation(previous);
    if (current.status === status) return current;
    if (current.status !== 'pending')
      throw new ActionError('La solicitud ya está procesada; requiere una reversión explícita', 'BAD_REQUEST');
    if (status === 'approved') {
      const dates = vacationDates(previous.startDate, previous.endDate);
      if (dates.daysRequested !== previous.daysRequested)
        throw new ActionError('La solicitud histórica no tiene un intervalo coherente', 'BAD_REQUEST');
      assertSeniority(previous.employee.fechaContratacion, dates.startDate);
      assertBalance(previous.employee, previous.daysRequested);
      await assertNoOverlap(tx, previous.employeeId, dates.startDate, dates.endDate, ['approved'], id);
      await tx.empleado.update({ where: { empleadoId: previous.employeeId }, data: {
        vacationDaysUsed: { increment: previous.daysRequested },
      } });
    }
    return tx.vacationRequest.update({
      where: { requestId: id },
      data: { status, ...(status === 'approved' ? { approvedBy, approvedAt: new Date() } : {}) }, include,
    });
  });
}

export async function deletePendingVacationRequest(tenantId: string, id: string) {
  return prisma.$transaction(async tx => {
    await acquireAccountingTenantLock(tx, tenantId);
    const previous = await tx.vacationRequest.findFirst({ where: { requestId: id, employee: { tenantId } } });
    if (!previous) throw new ActionError('Solicitud de vacaciones no encontrada', 'NOT_FOUND');
    if (!PENDING_VACATION.includes(previous.status))
      throw new ActionError('No se puede eliminar una solicitud ya procesada', 'BAD_REQUEST');
    await tx.vacationRequest.delete({ where: { requestId: id } });
  });
}
