'use server';

import { withAction } from '@/lib/server-actions';
import { prisma } from '@/lib/prisma';
import { requireFeature, requirePermission, requireTenant } from '@/lib/services/tenant-scope';
import { OVERTIME_RATE_MULTIPLIER, STANDARD_MONTHLY_HOURS } from '@/lib/payroll-formulas';
import type { AuthenticatedUser } from '@/lib/auth-middleware';

/**
 * @description Consulta los parámetros necesarios para anticipar un pago salarial.
 * @param {void} _input - Esta consulta no requiere parámetros.
 * @param {AuthenticatedUser} user - Usuario autenticado del tenant.
 * @returns Parámetros efectivos para la estimación del pago.
 */
export const getConfigDesglosePagoAction = withAction(async (_input: void, user: AuthenticatedUser) => {
  requireFeature(user, 'empleados', 'gestionar pagos de empleados');
  requirePermission(user, 'rrhh.salarios.crear', 'crear pagos de salario');
  const tenantId = requireTenant(user);
  const config = await prisma.nominaConfig.findUnique({
    where: { tenantId },
    select: { tarifaHoraExtra: true, horasMensualesEstandar: true, monedaPago: true },
  });
  return config ?? {
    tarifaHoraExtra: OVERTIME_RATE_MULTIPLIER,
    horasMensualesEstandar: STANDARD_MONTHLY_HOURS,
    monedaPago: 'CUP',
  };
});
