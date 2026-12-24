import { type NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { Prisma, EstadoCuentaPorPagar } from "@/generated/prisma/client"
import { z } from "zod"
import { VacationAccrualService } from "@/lib/vacation-accrual-service"
import { calculatePayrollFormulas, getPayrollConfig, calcularMontoHorasExtras, STANDARD_MONTHLY_HOURS, OVERTIME_RATE_MULTIPLIER } from "@/lib/payroll-formulas"
import { requirePermission, requireTenant, requireFeature } from "@/lib/services/tenant-scope"
import type { AuthenticatedUser } from "@/lib/auth-middleware"
import { ActionError } from "@/lib/server-actions";
import { lockPayrollMutation, assertPayrollEditAllowed } from "@/features/pago-salario/payroll-mutation-guard";
import { createOrGetPayroll } from "../payroll-generation"
import {
  PayrollDeletionError,
  reversePayrollReconciliations,
} from "@/features/empleados/payroll-reversal"

const calculatePayrollSchema = z.object({
  periodo: z.string().regex(/^\d{4}-\d{2}$/, "Formato de período inválido (YYYY-MM)"),
  employeeIds: z.array(z.string()).optional(),
  includeVacationAccrual: z.boolean().default(true),
  forceRecalculate: z.boolean().default(false)
});

const vacationService = new VacationAccrualService();

export async function getNominaHandler(
  request: NextRequest,
  _context: any,
  user: AuthenticatedUser,
) {
  try {
    requireFeature(user, 'nomina', 'gestionar nómina');
    const tenantId = requireTenant(user);
    const { searchParams } = new URL(request.url);
    const periodo = searchParams.get("periodo");
    const employeeId = searchParams.get("employeeId");

    const where: any = { tenantId };

    if (periodo) {
      where.periodo = periodo;
    }

    if (employeeId) {
      where.empleadoId = employeeId;
    }

    const payrolls = await prisma.pagosalario.findMany({
      where,
      include: {
        empleado: {
          select: {
            nombre: true,
            apellido: true,
            cargo: true,
            salarioBases: true
          }
        }
      },
      orderBy: {
        createdAt: "desc"
      }
    });

    return NextResponse.json(payrolls);
  } catch (error) {
    console.error("Error obteniendo nómina:", error);
    return NextResponse.json(
      { error: "Error interno del servidor" },
      { status: 500 }
    );
  }
}

export async function calculateNominaHandler(
  request: NextRequest,
  _context: any,
  user: AuthenticatedUser,
) {
  try {
    requireFeature(user, 'nomina', 'gestionar nómina');
    requirePermission(user, "rrhh.nomina.calcular", "calcular nómina");
    const tenantId = requireTenant(user);
    const body = await request.json();
    const validatedData = calculatePayrollSchema.parse(body);

    const { periodo, employeeIds, includeVacationAccrual = true, forceRecalculate = false } = validatedData;
    const [year, month] = periodo.split("-").map(Number);
    const startDate = new Date(year, month - 1, 1);
    const endDate = new Date(year, month, 0);
    const nextPeriodStart = new Date(year, month, 1);
    const hireCutoff = new Date(Date.UTC(year, month, 1));

    if (forceRecalculate) {
      const replacementEmployees = await prisma.empleado.findMany({
        where: {
          tenantId,
          ...(employeeIds?.length ? { empleadoId: { in: employeeIds } } : {}),
          fechaContratacion: { lt: hireCutoff },
        },
        select: { empleadoId: true },
      });
      if (!replacementEmployees.length || (employeeIds?.length && replacementEmployees.length !== new Set(employeeIds).size)) {
        return NextResponse.json(
          { error: "Los empleados seleccionados deben tener una contratación vigente para el período de nómina" },
          { status: 404 },
        );
      }
      await getPayrollConfig(periodo);
    }

    if (forceRecalculate && await prisma.pagosalario.count({ where: {
      periodo, tenantId, ...(employeeIds?.length ? { empleadoId: { in: employeeIds } } : {}),
    } })) {
      return NextResponse.json(
        { error: "La nómina existente debe eliminarse mediante el flujo de reversión antes de recalcular", code: "FINANCIAL_REVERSAL_REQUIRED" },
        { status: 409 },
      );
    }

    let empleados;
    if (employeeIds && employeeIds.length > 0) {
      empleados = await prisma.empleado.findMany({
        where: {
          tenantId,
          empleadoId: { in: employeeIds },
          fechaContratacion: { lt: hireCutoff }
        }
      });
    } else {
      empleados = await prisma.empleado.findMany({
        where: {
          tenantId,
          fechaContratacion: { lt: hireCutoff }
        }
      });
    }

    if (!empleados.length || (employeeIds?.length && empleados.length !== new Set(employeeIds).size)) {
      return NextResponse.json(
        { error: "Los empleados seleccionados deben tener una contratación vigente para el período de nómina" },
        { status: 404 }
      );
    }

    const payrollConfig = await getPayrollConfig(periodo);
    const nominaConfig = await prisma.nominaConfig.findUnique({ where: { tenantId } });

    const payrollRecords = [];
    const vacationResults = [];
    let allExisting = true;

    for (const empleado of empleados) {
      try {
        const attendances = await prisma.attendance.findMany({
          where: {
            employeeId: empleado.empleadoId,
            date: {
              gte: startDate,
              lt: nextPeriodStart
            }
          }
        });

        let totalHours = 0;
        let overtimeHours = 0;

        for (const attendance of attendances) {
          if (attendance.totalHours) {
            totalHours += Number(attendance.totalHours);
            const hours = Number(attendance.totalHours);
            if (hours > 8) {
              overtimeHours += hours - 8;
            }
          }
        }

        const baseSalary = empleado.salarioBases;
        const standardHours = STANDARD_MONTHLY_HOURS;

        // Las horas extras no entran al devengado base: se pagan aparte con la tarifa configurada
        // en `montoHorasExtras` (B-05). Sin asistencias se asume mes completo.
        const baseHoursWorked = totalHours > 0 ? totalHours - overtimeHours : standardHours;
        const bonificaciones = 0;
        const devengadoReal = (baseHoursWorked / standardHours) * baseSalary + bonificaciones;

        const calculations = calculatePayrollFormulas(devengadoReal, payrollConfig);
        const horasExtrasHoras = Math.round(overtimeHours);
        const montoHorasExtras = calcularMontoHorasExtras(horasExtrasHoras, baseSalary, nominaConfig ?? undefined);
        const tarifaHoraExtraEfectiva = nominaConfig?.tarifaHoraExtra ?? OVERTIME_RATE_MULTIPLIER;

        const { payrolls, created } = await createOrGetPayroll({
            empleadoId: empleado.empleadoId,
            // Bruto del período (base imponible); las deducciones van aparte.
            salario: Math.round(calculations.baseImponible),
            bonificaciones,
            deducciones: Math.round(calculations.deducciones.total),
            horasExtrasHoras,
            montoHorasExtras,
            periodo,
            tenantId,
            observaciones: `Devengado: ${devengadoReal.toFixed(2)}, Vacaciones (9.09%): ${calculations.vacaciones.toFixed(2)}. ` +
                           `Deducciones: 5%($${calculations.deducciones.p5.toFixed(2)}), 3%($${calculations.deducciones.p3.toFixed(2)})` +
                           (payrollConfig.aplicar12_5y1_5 ? `, 12.5%($${calculations.deducciones.p12_5.toFixed(2)}), 1.5%($${calculations.deducciones.p1_5.toFixed(2)})` : '') +
                           (horasExtrasHoras > 0 ? `. Horas extras: ${horasExtrasHoras} h × ${tarifaHoraExtraEfectiva} = $${montoHorasExtras}` : '')
        }, forceRecalculate);

        payrollRecords.push(...payrolls);
        if (created) allExisting = false;

        if (includeVacationAccrual) {
          try {
            const vacationResult = await vacationService.calculateAccrualForEmployee(
              empleado.empleadoId,
              endDate,
              periodo
            );
            vacationResults.push({
              empleadoId: empleado.empleadoId,
              empleado: `${empleado.nombre} ${empleado.apellido}`,
              ...vacationResult
            });
          } catch (vacationError) {
            console.error(`Error calculando vacaciones para empleado ${empleado.empleadoId}:`, vacationError);
            vacationResults.push({
              empleadoId: empleado.empleadoId,
              empleado: `${empleado.nombre} ${empleado.apellido}`,
              error: vacationError instanceof Error ? vacationError.message : "Error calculando vacaciones",
              processed: false
            });
          }
        }

      } catch (error) {
        allExisting = false;
        console.error(`Error procesando empleado ${empleado.empleadoId}:`, error);
        payrollRecords.push({
          empleadoId: empleado.empleadoId,
          empleado: `${empleado.nombre} ${empleado.apellido}`,
          error: error instanceof Error ? error.message : "Error procesando empleado",
          processed: false
        });
      }
    }

    if (allExisting) return NextResponse.json({
      payrolls: payrollRecords,
      vacationAccruals: vacationResults.length > 0 ? vacationResults : undefined,
      message: `Ya existe nómina calculada para este período con ${payrollRecords.length} registros`,
      existing: true,
    }, { status: 200 });
    return NextResponse.json({
      payrolls: payrollRecords,
      vacationAccruals: vacationResults.length > 0 ? vacationResults : undefined,
      message: `Nómina procesada para ${payrollRecords.length} empleados${vacationResults.length > 0 ? ` y acumulación de vacaciones para ${vacationResults.filter(v => v.processed).length} empleados` : ''}`
    }, { status: 201 });

  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        { error: "Datos inválidos", details: error.issues },
        { status: 400 }
      );
    }

    console.error("Error calculando nómina:", error);
    return NextResponse.json(
      { error: "Error interno del servidor" },
      { status: 500 }
    );
  }
}

const updatePayrollSchema = z.object({
  salario: z.number().min(0).optional(),
  bonificaciones: z.number().min(0).optional(),
  deducciones: z.number().min(0).optional(),
  horasExtras: z.number().min(0).optional(),
  observaciones: z.string().optional()
});

export async function getNominaByIdHandler(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
  user: AuthenticatedUser,
) {
  try {
    requireFeature(user, 'nomina', 'gestionar nómina');
    const tenantId = requireTenant(user);
    const { id } = await params;

    const payroll = await prisma.pagosalario.findFirst({
      where: { pgId: id, tenantId },
      include: {
        empleado: {
          select: {
            nombre: true,
            apellido: true,
            cargo: true,
            salarioBases: true
          }
        }
      }
    });

    if (!payroll) {
      return NextResponse.json(
        { error: "Registro de nómina no encontrado" },
        { status: 404 }
      );
    }

    return NextResponse.json(payroll);
  } catch (error) {
    console.error("Error obteniendo registro de nómina:", error);
    return NextResponse.json(
      { error: "Error interno del servidor" },
      { status: 500 }
    );
  }
}

export async function updateNominaHandler(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
  user: AuthenticatedUser,
) {
  try {
    requireFeature(user, 'nomina', 'gestionar nómina');
    requirePermission(user, "rrhh.nomina.editar", "editar nómina");
    const tenantId = requireTenant(user);
    const { id } = await params;
    const body = await request.json();
    const validatedData = updatePayrollSchema.parse(body);

    const updatedPayroll = await prisma.$transaction(async tx => {
      await lockPayrollMutation(tx, tenantId, id);
      const existingPayroll = await tx.pagosalario.findFirst({
        where: { pgId: id, tenantId }
      });

      if (!existingPayroll) return null;

      // B-05: `horasExtras` de entrada es una cantidad de horas; persistir en
      // `horasExtrasHoras` y recalcular su dinero con la tarifa del empleado.
      const { horasExtras, ...camposDirectos } = validatedData;
      const data = { ...camposDirectos } as typeof camposDirectos & { horasExtrasHoras?: number; montoHorasExtras?: number };
      if (horasExtras !== undefined) {
        const [empleado, config] = await Promise.all([
          tx.empleado.findFirst({ where: { empleadoId: existingPayroll.empleadoId, tenantId }, select: { salarioBases: true } }),
          tx.nominaConfig.findUnique({ where: { tenantId } }),
        ]);
        data.horasExtrasHoras = horasExtras;
        data.montoHorasExtras = calcularMontoHorasExtras(horasExtras, empleado?.salarioBases ?? 0, config ?? undefined);
      }

      await assertPayrollEditAllowed(tx, tenantId, id, existingPayroll, data);
      return tx.pagosalario.update({
        where: { pgId: id },
        data,
        include: {
          empleado: {
            select: {
              nombre: true,
              apellido: true,
              cargo: true,
              salarioBases: true
            }
          }
        }
      });
    });
    if (!updatedPayroll) return NextResponse.json({ error: "Registro de nómina no encontrado" }, { status: 404 });

    return NextResponse.json(updatedPayroll);
  } catch (error) {
    if (error instanceof ActionError && error.code === 'NOMINA_PAGADA') {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 409 });
    }
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        { error: "Datos inválidos", details: error.issues },
        { status: 400 }
      );
    }

    console.error("Error actualizando registro de nómina:", error);
    return NextResponse.json(
      { error: "Error interno del servidor" },
      { status: 500 }
    );
  }
}

export async function deleteNominaHandler(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
  user: AuthenticatedUser,
) {
  try {
    requireFeature(user, 'nomina', 'gestionar nómina');
    requirePermission(user, "rrhh.nomina.eliminar", "eliminar nómina");
    const tenantId = requireTenant(user);
    const { id } = await params;

    const result = await prisma.$transaction(async (tx) => {
      // Claim the row atomically. A concurrent DELETE waits for this lock and then
      // observes the row as gone, making retries idempotent.
      await lockPayrollMutation(tx, tenantId, id);

      const existingPayroll = await tx.pagosalario.findFirst({
        where: { pgId: id, tenantId },
        select: { pgId: true },
      });

      if (!existingPayroll) {
        throw new PayrollDeletionError(
          "Registro de nómina no encontrado",
          404,
          "NOT_FOUND",
        );
      }

      const reconciliaciones = await tx.reconciliacionGasto.findMany({
        where: { tenantId, pgId: id },
        select: {
          reconciliacionId: true,
          pgId: true,
          cuentaId: true,
          monto: true,
          montoConvertido: true,
          cuentaPorPagarId: true,
          estado: true,
          moneda: true,
          tasaCambio: true,
          fechaReconciliacion: true,
          fxProvenanceSource: true,
        },
      });

      await reversePayrollReconciliations(tx, reconciliaciones, tenantId, user.userId);

      await tx.reconciliacionGasto.deleteMany({
        where: { tenantId, pgId: id },
      });

      const deleted = await tx.pagosalario.deleteMany({
        where: { tenantId, pgId: id },
      });
      if (deleted.count !== 1) {
        throw new PayrollDeletionError(
          "Registro de nómina no encontrado",
          404,
          "NOT_FOUND",
        );
      }

      return { reconciliacionesRevertidas: reconciliaciones.length };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

    return NextResponse.json({
      message: "Registro de nómina eliminado",
      ...result,
    });
  } catch (error) {
    if (error instanceof PayrollDeletionError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status },
      );
    }
    console.error("Error eliminando registro de nómina:", error);
    return NextResponse.json(
      { error: "Error interno del servidor" },
      { status: 500 }
    );
  }
}
