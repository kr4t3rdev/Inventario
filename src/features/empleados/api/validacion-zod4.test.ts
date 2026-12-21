import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import type { AuthenticatedUser } from '@/lib/auth-middleware';

const dbCall = vi.hoisted(() => vi.fn(() => {
  throw new Error('La validación debe terminar antes de acceder a Prisma');
}));
vi.mock('@/lib/prisma', () => ({
  prisma: {
    empleado: { findFirst: dbCall, findMany: dbCall, update: dbCall },
    pagosalario: { findFirst: dbCall, findMany: dbCall, create: dbCall, update: dbCall },
    vacationRequest: { findFirst: dbCall, create: dbCall, update: dbCall },
    vacationAccrual: { findMany: dbCall, create: dbCall, upsert: dbCall },
    employeeWorkSchedule: { upsert: dbCall },
    $transaction: dbCall,
  },
}));
vi.mock('@/lib/services/tenant-scope', () => ({
  requireFeature: vi.fn(),
  requirePermission: vi.fn(),
  requireTenant: vi.fn(() => 'tenant-1'),
}));

import { calculateNominaHandler, updateNominaHandler } from './nomina';
import {
  calculateVacacionAccumulacionHandler,
  createVacacionHandler,
  massAccrualHandler,
  updateVacacionHandler,
} from './vacaciones';
import { upsertWorkScheduleHandler } from './work-schedules';

const user: AuthenticatedUser = {
  userId: 'rrhh-qa', name: 'QA', email: 'rrhh@example.test', isActive: true,
  role: 'admin', tenantId: 'tenant-1', tenantRole: 'manager',
};
const context = { params: Promise.resolve({ id: '1' }) };

describe('contrato HTTP de validación de RR. HH.', () => {
  beforeEach(() => { dbCall.mockClear(); });

  it.each([
    ['cálculo nómina', calculateNominaHandler, { periodo: 'mal' }, 'periodo', 'Formato de período inválido (YYYY-MM)'],
    ['actualización nómina', updateNominaHandler, { salario: -1 }, 'salario', expect.any(String)],
    ['solicitud vacaciones', createVacacionHandler, { employeeId: '', startDate: '2026-03-01', endDate: '2026-03-02' }, 'employeeId', 'ID de empleado requerido'],
    ['actualización vacaciones', updateVacacionHandler, { status: 'otro' }, 'status', expect.any(String)],
    ['acumulación vacaciones', calculateVacacionAccumulacionHandler, { employeeId: '', periodo: '2026-03' }, 'employeeId', 'ID de empleado requerido'],
    ['acumulación masiva', massAccrualHandler, { periodo: 'mal' }, 'periodo', 'Formato de período inválido (YYYY-MM)'],
    ['horario', upsertWorkScheduleHandler,
      { employeeId: 'empleado-qa', dayOfWeek: 1, startTime: '25:00', endTime: '16:00', scheduledHours: 8 },
      'startTime', 'Formato de hora inválido (HH:MM)'],
  ] as const)('%s devuelve un error de campo sin acceder a datos', async (_nombre, handler, body, field, message) => {
    const request = new NextRequest('http://localhost/api/test', {
      method: 'POST',
      body: JSON.stringify(body),
    });
    const response = await handler(request, context, user);
    const result = await response.json();

    expect(response.status).toBe(400);
    expect(result.error).toBe('Datos inválidos');
    expect(result.details).toEqual([expect.objectContaining({ path: [field], message })]);
    expect(dbCall).not.toHaveBeenCalled();
  });

  it('conserva los detalles de los tres campos inválidos en una sola respuesta', async () => {
    const response = await createVacacionHandler(new NextRequest('http://localhost/api/test', {
      method: 'POST',
      body: JSON.stringify({ employeeId: '', startDate: '', endDate: '' }),
    }), context, user);
    const result = await response.json();

    expect(response.status).toBe(400);
    expect(result.details).toHaveLength(3);
    expect(result.details).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: ['employeeId'], message: 'ID de empleado requerido' }),
      expect.objectContaining({ path: ['startDate'], message: 'Fecha de inicio requerida' }),
      expect.objectContaining({ path: ['endDate'], message: 'Fecha de fin requerida' }),
    ]));
    expect(dbCall).not.toHaveBeenCalled();
  });
});
