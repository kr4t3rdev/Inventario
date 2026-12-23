/**
 * @description Server Actions para la feature de Arqueo de Caja.
 */
"use server";

import { revalidatePath } from "next/cache";
import { withAction, ActionError } from "@/lib/server-actions";
import { prisma } from "@/lib/prisma";
import { requireTenant } from "@/lib/services/tenant-scope";
import { getShiftExpected } from "@/features/turnos-pos/shift-expected";
import { registerShiftCount } from "./shift-count-service";
import { realizarArqueoSchema, listarArqueosSchema } from "./schemas";
import type { RealizarArqueoInput, ListarArqueosInput } from "./schemas";
import type { AuthenticatedUser } from "@/lib/auth-middleware";

// ─── Constantes ───────────────────────────────────────────


/**
 * @description Calcula el total en efectivo CUP desde el conteo de billetes.
 */
// ─── Server Actions ───────────────────────────────────────

/**
 * @description Calcula los valores esperados de caja para un turno.
 * Suma el fondo inicial más todas las ventas del turno desglosadas por método de pago.
 *
 * @param {string} turnoId - ID del turno
 * @returns {Promise<EsperadosArqueo>} Valores esperados
 * @throws {ActionError} Si el turno no existe o no pertenece al tenant
 */
export const getEsperadosArqueoAction = withAction(
	async (turnoId: string, user: AuthenticatedUser) => {
		const tenantId = requireTenant(user);

		const turno = await prisma.turnoPuntoVenta.findFirst({ where: { id: turnoId, tenantId } });
		if (!turno) throw new ActionError("Turno no encontrado", "NOT_FOUND");
		return await getShiftExpected(prisma, { ...turno, tenantId });
	},
);

/**
 * @description Realiza el arqueo de caja de un turno: registra el conteo físico,
 * calcula los esperados desde las ventas y determina diferencias.
 * NO cierra el turno — eso se hace desde CuadreTurnoDialog.
 *
 * @param {RealizarArqueoInput} input - Conteo físico y datos del arqueo
 * @returns {Promise<{ arqueo: ArqueoCaja, diferencias: { cup: number, usd: number } }>}
 * @throws {ActionError} Si el turno no existe, no está abierto, o el arqueo está contabilizado
 */
export const realizarArqueoAction = withAction(
	async (input: RealizarArqueoInput, user: AuthenticatedUser) => {
		const parsed = realizarArqueoSchema.parse(input);
		const tenantId = requireTenant(user);

		const result = await registerShiftCount(tenantId, user.userId, parsed);
		revalidatePath("/busy/puntosDeVenta");
		revalidatePath("/busy/sales");
		return result;
	},
);

/**
 * @description Lista arqueos de caja con filtros opcionales.
 * Incluye datos del turno, punto de venta y empleado.
 *
 * @param {ListarArqueosInput} input - Filtros (fecha, PV, solo diferencias)
 * @returns {Promise<ArqueoCajaConRelaciones[]>} Lista de arqueos
 */
export const getArqueosAction = withAction(
	async (input: ListarArqueosInput, user: AuthenticatedUser) => {
		const parsed = listarArqueosSchema.parse(input);
		const tenantId = requireTenant(user);

		const where: Record<string, unknown> = { tenantId };

		if (parsed.puntoDeVentaId) {
			where.puntoDeVentaId = parsed.puntoDeVentaId;
		}

		if (parsed.soloConDiferencia) {
			where.OR = [{ diferenciaCup: { not: 0 } }, { diferenciaUsd: { not: 0 } }];
		}

		if (parsed.fechaDesde || parsed.fechaHasta) {
			where.createdAt = {};
			if (parsed.fechaDesde) {
				(where.createdAt as Record<string, unknown>).gte = new Date(
					`${parsed.fechaDesde}T00:00:00`,
				);
			}
			if (parsed.fechaHasta) {
				(where.createdAt as Record<string, unknown>).lte = new Date(
					`${parsed.fechaHasta}T23:59:59.999`,
				);
			}
		}

		const arqueos = await prisma.arqueoCaja.findMany({
			where,
			include: {
				turno: {
					include: {
						puntoDeVenta: { select: { pvId: true, nombre: true } },
						empleado: {
							select: { empleadoId: true, nombre: true, apellido: true },
						},
					},
				},
			},
			orderBy: { createdAt: "desc" },
			take: parsed.limit,
		});

		return arqueos;
	},
);
