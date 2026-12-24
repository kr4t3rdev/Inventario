import { prisma } from '@/lib/prisma';
import { Prisma } from '@/generated/prisma/client';
import { ActionError } from '@/lib/server-actions/types';
import { acquireAccountingTenantLock } from '@/features/contabilidad/services/accounting-tenant-lock-service';

const include = { employee: { select: { nombre: true, apellido: true, cargo: true } } } as const;
function parseTime(value: string): Date {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new ActionError('Fecha de asistencia inválida', 'BAD_REQUEST');
  return date;
}

export async function registerAttendance(tenantId: string, employeeId: string, action: 'checkin' | 'checkout') {
  return prisma.$transaction(async tx => {
    await acquireAccountingTenantLock(tx, tenantId);
    if (!await tx.empleado.findFirst({ where: { empleadoId: employeeId, tenantId } }))
      throw new ActionError('Empleado no encontrado', 'NOT_FOUND');
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const nextDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const rows = await tx.attendance.findMany({ where: { employeeId, date: { gte: today, lt: nextDay } }, take: 2 });
    if (rows.length > 1) throw new ActionError('Existen registros de asistencia diarios duplicados; requiere conciliación', 'CONFLICT');
    const row = rows[0];
    if (action === 'checkin') {
      if (row?.checkIn) throw new ActionError('Ya se registró entrada para hoy', 'CONFLICT');
      if (row) return tx.attendance.update({ where: { attendanceId: row.attendanceId }, data: { checkIn: now, status: 'present' }, include });
      return tx.attendance.create({ data: { employeeId, date: today, checkIn: now, status: 'present' }, include });
    }
    if (!row?.checkIn) throw new ActionError('Debe registrar entrada antes de salida', 'BAD_REQUEST');
    if (row.checkOut) throw new ActionError('Ya se registró salida para hoy', 'CONFLICT');
    const hours = (now.getTime() - row.checkIn.getTime()) / 3_600_000;
    if (!Number.isFinite(hours) || hours < 0) throw new ActionError('Intervalo de asistencia no válido', 'BAD_REQUEST');
    return tx.attendance.update({ where: { attendanceId: row.attendanceId },
      data: { checkOut: now, totalHours: new Prisma.Decimal(hours), status: 'present' }, include });
  });
}

export async function updateManualAttendance(tenantId: string, input: {
  attendanceId: string; manualCheckIn?: string; manualCheckOut?: string; notes?: string; approvedBy?: string;
}) {
  const manualCheckIn = input.manualCheckIn ? parseTime(input.manualCheckIn) : undefined;
  const manualCheckOut = input.manualCheckOut ? parseTime(input.manualCheckOut) : undefined;
  return prisma.$transaction(async tx => {
    await acquireAccountingTenantLock(tx, tenantId);
    const row = await tx.attendance.findFirst({ where: { attendanceId: input.attendanceId, employee: { tenantId } } });
    if (!row) throw new ActionError('Registro de asistencia no encontrado', 'NOT_FOUND');
    const data: Prisma.AttendanceUpdateInput = { manualCheckIn, manualCheckOut, notes: input.notes, isManualEntry: true,
      ...(input.approvedBy ? { approvedBy: input.approvedBy, approvedAt: new Date() } : {}) };
    if (manualCheckIn || manualCheckOut) {
      const start = manualCheckIn ?? row.manualCheckIn ?? row.checkIn;
      const end = manualCheckOut ?? row.manualCheckOut ?? row.checkOut;
      if (start && end) {
        const hours = (end.getTime() - start.getTime()) / 3_600_000;
        if (!Number.isFinite(hours) || hours < 0) throw new ActionError('Intervalo de asistencia no válido', 'BAD_REQUEST');
        data.totalHours = new Prisma.Decimal(hours);
        const schedule = await tx.employeeWorkSchedule.findFirst({ where: {
          employeeId: row.employeeId, dayOfWeek: row.date.getDay(), isWorkingDay: true,
        } });
        if (schedule) data.overtimeHours = new Prisma.Decimal(Math.max(0, hours - Number(schedule.scheduledHours)));
      }
    }
    return tx.attendance.update({ where: { attendanceId: row.attendanceId }, data, include });
  });
}
