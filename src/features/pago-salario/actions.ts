/**
 * @description Server Actions para pago de salarios.
 *
 * @module features/pago-salario/actions
 */
"use server";

import { revalidatePath } from "next/cache";
import { withAction, ActionError } from "@/lib/server-actions";
import { prisma } from "@/lib/prisma";
import { requireFeature, requireTenant, requirePermission } from "@/lib/services/tenant-scope";
import { pagoSalarioSchema, pagoSalarioUpdateSchema } from "./schemas";
import type { PagoSalarioInput, PagoSalarioUpdateInput } from "./schemas";
import type { AuthenticatedUser } from "@/lib/auth-middleware";
import { Prisma } from "@/generated/prisma/client";
import { reversePayrollReconciliations } from "@/features/empleados/payroll-reversal";
import { lockPayrollMutation, assertPayrollEditAllowed } from "./payroll-mutation-guard";
import { calcularMontoHorasExtras } from "@/lib/payroll-formulas";

const PAGO_SALARIO_INCLUDE = { empleado: true } as const;

export const getPagoSalariosAction = withAction(
	async (_input: void, user: AuthenticatedUser) => {
		requireFeature(user, 'empleados', 'gestionar pagos de empleados');
		const tenantId = requireTenant(user);
		return prisma.pagosalario.findMany({
			where: { tenantId },
			include: PAGO_SALARIO_INCLUDE,
			orderBy: { createdAt: "desc" },
		});
	},
);

export const getPagoSalarioByIdAction = withAction(
	async (id: string, user: AuthenticatedUser) => {
		requireFeature(user, 'empleados', 'gestionar pagos de empleados');
		const tenantId = requireTenant(user);
		const pago = await prisma.pagosalario.findFirst({
			where: { pgId: id, tenantId },
			include: PAGO_SALARIO_INCLUDE,
		});
		if (!pago)
			throw new ActionError("Pago de salario no encontrado", "NOT_FOUND");
		return pago;
	},
);

export const createPagoSalarioAction = withAction(
	async (input: PagoSalarioInput, user: AuthenticatedUser) => {
		requireFeature(user, 'empleados', 'gestionar pagos de empleados');
		requirePermission(user, "rrhh.salarios.crear", "crear pagos de salario");
		const parsed = pagoSalarioSchema.parse(input);
		const tenantId = requireTenant(user);

		const empleado = await prisma.empleado.findFirst({
			where: { empleadoId: parsed.empleadoId, tenantId },
		});
		if (!empleado) throw new ActionError("Empleado no encontrado", "NOT_FOUND");

		const now = new Date();
		const periodo = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;

		// F-5: la tarifa/horas estándar puede estar configurada por tenant; sin
		// config la fórmula cae a los defaults vigentes (1.5 / 192).
		const nominaConfig = await prisma.nominaConfig.findUnique({
			where: { tenantId },
		});

		// B-05: `horasExtras` de entrada es una cantidad de HORAS; su dinero se
		// calcula con la tarifa del salario base del empleado y se guarda aparte.
		const horasExtrasHoras = parsed.horasExtras ?? 0;
		const montoHorasExtras = calcularMontoHorasExtras(
			horasExtrasHoras,
			empleado.salarioBases ?? 0,
			nominaConfig ?? undefined,
		);

		const pago = await prisma.pagosalario.create({
			data: {
				empleadoId: parsed.empleadoId,
				salario: parsed.salario,
				periodo,
				bonificaciones: parsed.bonificaciones ?? 0,
				deducciones: parsed.deducciones ?? 0,
				horasExtrasHoras,
				montoHorasExtras,
				observaciones: parsed.observaciones ?? null,
				tenantId,
			},
			include: PAGO_SALARIO_INCLUDE,
		});

		revalidatePath("/busy/empleados");
		return pago;
	},
);

export const updatePagoSalarioAction = withAction(
	async (input: PagoSalarioUpdateInput, user: AuthenticatedUser) => {
		requireFeature(user, 'empleados', 'gestionar pagos de empleados');
		requirePermission(user, "rrhh.salarios.editar", "editar pagos de salario");
		const parsed = pagoSalarioUpdateSchema.parse(input);
		const { pgId, ...data } = parsed;
		const tenantId = requireTenant(user);

		const pago = await prisma.$transaction(async (tx) => {
			await lockPayrollMutation(tx, tenantId, pgId);
			const existing = await tx.pagosalario.findFirst({
				where: { pgId, tenantId },
			});
			if (!existing)
				throw new ActionError("Pago de salario no encontrado", "NOT_FOUND");

			// B-05: al editar horas, persistirlas en `horasExtrasHoras` y recalcular
			// su dinero con la tarifa actual del empleado (F-5: y la config del tenant).
			let overridesHoras: { horasExtrasHoras: number; montoHorasExtras: number } | undefined;
			if (data.horasExtras !== undefined) {
				const [empleado, nominaConfig] = await Promise.all([
					tx.empleado.findFirst({
						where: { empleadoId: existing.empleadoId, tenantId },
						select: { salarioBases: true },
					}),
					tx.nominaConfig.findUnique({ where: { tenantId } }),
				]);
				overridesHoras = {
					horasExtrasHoras: data.horasExtras,
					montoHorasExtras: calcularMontoHorasExtras(
						data.horasExtras,
						empleado?.salarioBases ?? 0,
						nominaConfig ?? undefined,
					),
				};
			}

			await assertPayrollEditAllowed(tx, tenantId, pgId, existing, { ...data, ...overridesHoras });
			return tx.pagosalario.update({
				where: { pgId },
				data: {
					...(data.empleadoId !== undefined && { empleadoId: data.empleadoId }),
					...(data.salario !== undefined && { salario: data.salario }),
					...(data.bonificaciones !== undefined && {
						bonificaciones: data.bonificaciones,
					}),
					...(data.deducciones !== undefined && {
						deducciones: data.deducciones,
					}),
					...(overridesHoras !== undefined && overridesHoras),
					...(data.observaciones !== undefined && {
						observaciones: data.observaciones,
					}),
				},
				include: PAGO_SALARIO_INCLUDE,
			});
		});

		revalidatePath("/busy/empleados");
		return pago;
	},
);

export const deletePagoSalarioAction = withAction(
	async (id: string, user: AuthenticatedUser) => {
		requireFeature(user, 'empleados', 'gestionar pagos de empleados');
		requirePermission(user, "rrhh.salarios.eliminar", "eliminar pagos de salario");
		const tenantId = requireTenant(user);
		await prisma.$transaction(async (tx) => {
			await lockPayrollMutation(tx, tenantId, id);
			const existing = await tx.pagosalario.findFirst({
				where: { pgId: id, tenantId },
				select: { pgId: true },
			});
			if (!existing)
				throw new ActionError("Pago de salario no encontrado", "NOT_FOUND");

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
			if (deleted.count !== 1)
				throw new ActionError("Pago de salario no encontrado", "NOT_FOUND");
		}, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
		revalidatePath("/busy/empleados");
		return { success: true };
	},
);
