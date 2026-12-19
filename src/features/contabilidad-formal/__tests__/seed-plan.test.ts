/**
 * @description Contratos del seed del plan de cuentas (CTA-0 T1).
 * El servicio recibe un `tx` (transacción Prisma) y persiste diarios, cuentas
 * y mapeo de roles con upserts idempotentes: nunca create/createMany, los
 * padres se insertan antes que los hijos y los roles se resuelven a los ids
 * de cuenta generados. Se mockea el tx completo (barrera MM-B: nada de prisma
 * real en unitarios).
 */
import { describe, expect, it, vi } from 'vitest';

import {
	seedPlanContable,
	seedPlantillasGlobales,
	type SeedTx,
} from '@/features/contabilidad-formal/services/seed-plan-contable';
import {
	CUENTAS_PLAN_DEFAULT,
	DIARIOS_DEFAULT,
	PLANTILLAS_DEFAULT,
	ROLES_CUENTA_DEFAULT,
	padreDeCodigo,
} from '@/features/contabilidad-formal/lib/plan-default';

const TENANT_ID = 'tenant-test-1';

interface UpsertCall {
	where: Record<string, unknown>;
	create: Record<string, unknown>;
	update: Record<string, unknown>;
}

/**
 * @description Construye un tx mockeado cuyos upserts de cuentas devuelven ids
 * derivados del código (`cta-<codigo>`) para verificar la resolución padre/hijo
 * y el mapeo de roles.
 */
function crearTxMock(): {
	tx: SeedTx;
	llamadasCuentas: UpsertCall[];
	llamadasDiarios: UpsertCall[];
	llamadasRoles: UpsertCall[];
	llamadasPlantillas: UpsertCall[];
} {
	const llamadasCuentas: UpsertCall[] = [];
	const llamadasDiarios: UpsertCall[] = [];
	const llamadasRoles: UpsertCall[] = [];
	const llamadasPlantillas: UpsertCall[] = [];

	const tx: SeedTx = {
		diario: {
			upsert: vi.fn(async (args: UpsertCall) => {
				llamadasDiarios.push(args);
				return { diarioId: `dia-${(args.create as { codigo: string }).codigo}` };
			}),
		},
		cuentaContable: {
			upsert: vi.fn(async (args: UpsertCall) => {
				llamadasCuentas.push(args);
				return {
					cuentaContableId: `cta-${(args.create as { codigo: string }).codigo}`,
					esDeSistema: true,
					tipo: args.create.tipo as string,
					naturaleza: args.create.naturaleza as string,
					aceptaMovimiento: args.create.aceptaMovimiento as boolean,
					activa: true,
				};
			}),
		},
		cuentaRolTenant: {
			findUnique: vi.fn(async () => null),
			upsert: vi.fn(async (args: UpsertCall) => {
				llamadasRoles.push(args);
				return { cuentaRolId: `rol-${(args.create as { rol: string }).rol}` };
			}),
		},
		plantillaAsiento: {
			upsert: vi.fn(async (args: UpsertCall) => {
				llamadasPlantillas.push(args);
				return { plantillaId: 'tpl-1' };
			}),
		},
	};

	return { tx, llamadasCuentas, llamadasDiarios, llamadasRoles, llamadasPlantillas };
}

describe('seedPlanContable', () => {
	it('rechaza un cliente Prisma raíz antes de escribir', async () => {
		const { tx, llamadasDiarios } = crearTxMock();
		const rootClient = Object.assign(tx, {
			$connect: () => {},
			$disconnect: () => {},
			$transaction: () => {},
		});

		await expect(seedPlanContable(rootClient, TENANT_ID)).rejects.toThrow('transacción');
		expect(llamadasDiarios).toHaveLength(0);
	});

	it('acepta un cliente de transacción Prisma 7 que conserva $transaction', async () => {
		const { tx, llamadasDiarios } = crearTxMock();
		const prisma7TransactionClient = Object.assign(tx, { $transaction: () => {} });

		await expect(seedPlanContable(prisma7TransactionClient, TENANT_ID)).resolves.toBeDefined();
		expect(llamadasDiarios).toHaveLength(DIARIOS_DEFAULT.length);
	});

	it('permite una cuenta predeterminada incompatible si el rol ya está asignado', async () => {
		const { tx } = crearTxMock();
		tx.cuentaRolTenant.findUnique = vi.fn(async () => ({ cuentaRolId: 'rol-existente' }));
		const upsert = tx.cuentaContable.upsert;
		tx.cuentaContable.upsert = vi.fn(async (args) => {
			const cuenta = await upsert(args);
			return args.create.codigo === '4.6' ? { ...cuenta, esDeSistema: false } : cuenta;
		});
		await expect(seedPlanContable(tx, TENANT_ID)).resolves.toBeDefined();
	});
	it('rechaza tenant vacío antes de tocar la base de datos', async () => {
		const { tx, llamadasCuentas } = crearTxMock();
		await expect(seedPlanContable(tx, '')).rejects.toThrow();
		expect(llamadasCuentas).toHaveLength(0);
	});

	it('siembra los 7 diarios con upserts tenant-scoped', async () => {
		const { tx, llamadasDiarios } = crearTxMock();
		await seedPlanContable(tx, TENANT_ID);
		expect(llamadasDiarios).toHaveLength(7);
		expect(llamadasDiarios).toHaveLength(DIARIOS_DEFAULT.length);
		for (const llamada of llamadasDiarios) {
			expect(JSON.stringify(llamada.where)).toContain(TENANT_ID);
			expect(llamada.create.tenantId).toBe(TENANT_ID);
		}
	});

	it('siembra todas las cuentas del plan con tenantId y padres antes que hijos', async () => {
		const { tx, llamadasCuentas } = crearTxMock();
		const resultado = await seedPlanContable(tx, TENANT_ID);
		expect(resultado.cuentas).toBe(CUENTAS_PLAN_DEFAULT.length);
		expect(llamadasCuentas).toHaveLength(CUENTAS_PLAN_DEFAULT.length);

		const ordenPorCodigo = new Map<string, number>();
		llamadasCuentas.forEach((llamada, index) => {
			const create = llamada.create as { codigo: string; tenantId: string; padre?: unknown };
			expect(create.tenantId).toBe(TENANT_ID);
			ordenPorCodigo.set(create.codigo, index);
		});
		for (const cuenta of CUENTAS_PLAN_DEFAULT) {
			const padre = padreDeCodigo(cuenta.codigo);
			if (!padre) continue;
			expect(
				ordenPorCodigo.get(padre)!,
				`padre ${padre} debe insertarse antes que ${cuenta.codigo}`,
			).toBeLessThan(ordenPorCodigo.get(cuenta.codigo)!);
		}
	});

	it('conecta cada hija con su padre vía FK escalar', async () => {
		const { tx, llamadasCuentas } = crearTxMock();
		await seedPlanContable(tx, TENANT_ID);
		for (const llamada of llamadasCuentas) {
			const create = llamada.create as { codigo: string; padreId?: string };
			const padre = padreDeCodigo(create.codigo);
			if (!padre) {
				expect(create.padreId, `${create.codigo} no debe tener padreId`).toBeUndefined();
			} else {
				expect(create.padreId).toBe(`cta-${padre}`);
			}
		}
	});

	it('mapea todos los roles, incluidos los intereses moratorios, a cuentas hoja', async () => {
		const { tx, llamadasRoles } = crearTxMock();
		const resultado = await seedPlanContable(tx, TENANT_ID);
		expect(resultado.roles).toBe(25);
		expect(llamadasRoles).toHaveLength(25);
		for (const rol of ['INTERESES_MORATORIOS_GANADOS', 'GASTOS_MORATORIOS']) {
			const mapping = llamadasRoles.find((llamada) => llamada.create.rol === rol);
			expect(mapping, `falta el rol ${rol}`).toBeDefined();
			const codigo = ROLES_CUENTA_DEFAULT[rol as keyof typeof ROLES_CUENTA_DEFAULT];
			const cuenta = CUENTAS_PLAN_DEFAULT.find((item) => item.codigo === codigo);
			expect(cuenta?.aceptaMovimiento).toBe(true);
		}
		for (const llamada of llamadasRoles) {
			const create = llamada.create as { rol: string; cuentaId: string; tenantId: string };
			expect(create.tenantId).toBe(TENANT_ID);
			const codigoEsperado = ROLES_CUENTA_DEFAULT[create.rol as keyof typeof ROLES_CUENTA_DEFAULT];
			expect(codigoEsperado, `rol ${create.rol} sin mapeo por defecto`).toBeDefined();
			expect(create.cuentaId).toBe(`cta-${codigoEsperado}`);
		}
	});

	it('es idempotente: una segunda ejecución usa los mismos upserts', async () => {
		const { tx, llamadasCuentas } = crearTxMock();
		const primero = await seedPlanContable(tx, TENANT_ID);
		const segundo = await seedPlanContable(tx, TENANT_ID);
		expect(segundo).toEqual(primero);
		expect(llamadasCuentas).toHaveLength(CUENTAS_PLAN_DEFAULT.length * 2);
		const unicosPrimera = new Set(
			llamadasCuentas
				.slice(0, CUENTAS_PLAN_DEFAULT.length)
				.map((llamada) => JSON.stringify(llamada.where)),
		);
		expect(unicosPrimera.size).toBe(CUENTAS_PLAN_DEFAULT.length);
	});

	it('rechaza una cuenta moratoria preexistente que no pertenece al plan de sistema', async () => {
		const { tx } = crearTxMock();
		const upsert = tx.cuentaContable.upsert;
		tx.cuentaContable.upsert = vi.fn(async (args) => {
			const cuenta = await upsert(args);
			return args.create.codigo === '4.6' ? { ...cuenta, esDeSistema: false } : cuenta;
		});
		await expect(seedPlanContable(tx, TENANT_ID)).rejects.toThrow('4.6');
	});
});

describe('seedPlantillasGlobales', () => {
	it('mantiene balanceadas las plantillas de devolución en ambos sentidos FX', () => {
		const eventos = ['ANTICIPO_CLIENTE_DEVUELTO', 'ANTICIPO_PROVEEDOR_REINTEGRADO'] as const;
		for (const evento of eventos) {
			for (const diferencia of [-100, 0, 100]) {
				const condicion = diferencia > 0
					? 'FX_POSITIVA'
					: diferencia < 0 ? 'FX_NEGATIVA' : 'SIN_DIFERENCIA_FX';
				const lineas = PLANTILLAS_DEFAULT.filter((linea) =>
					linea.evento === evento && (!linea.condicion || linea.condicion === condicion));
				const monto = (regla: string) => {
					switch (regla) {
						case 'TOTAL': return 700;
						case 'TOTAL_MENOS_DIFERENCIA': return 700 - Math.abs(diferencia);
						case 'TOTAL_MAS_DIFERENCIA': return 700 + Math.abs(diferencia);
						case 'DIFERENCIA_FX': return Math.abs(diferencia);
						default: throw new Error(`Regla inesperada: ${regla}`);
					}
				};
				const debe = lineas.filter((linea) => linea.lado === 'DEBE')
					.reduce((suma, linea) => suma + monto(linea.montoRegla), 0);
				const haber = lineas.filter((linea) => linea.lado === 'HABER')
					.reduce((suma, linea) => suma + monto(linea.montoRegla), 0);
				expect(debe).toBe(haber);
			}
		}
	});

	it('la devolución de venta compensa el ingreso revertido con las tres salidas reales', () => {
		const lineas = PLANTILLAS_DEFAULT.filter((linea) => linea.evento === 'DEVOLUCION_VENTA');
		expect(lineas.map((linea) => `${linea.lado}:${linea.rolCuenta}:${linea.montoRegla}`)).toEqual([
			'DEBE:VENTAS_PRODUCTOS:TOTAL',
			'HABER:CXC_CLIENTES:MONTO_APLICADO_CXC',
			'HABER:ANTICIPOS_CLIENTES:MONTO_SALDO_FAVOR',
			'HABER:CAJA_PRINCIPAL:MONTO_REEMBOLSADO',
			'DEBE:INVENTARIOS:COSTO_FIFO',
			'HABER:COSTO_VENTAS:COSTO_FIFO',
		]);

		// El desglose debe cuadrar siempre: las tres salidas suman el total
		// revertido y el par FIFO se mueve por el mismo costo.
		for (const [aplicado, saldo, reembolsado] of [[600, 250, 150], [1000, 0, 0], [0, 0, 1000]]) {
			const total = aplicado + saldo + reembolsado;
			const costoFifo = 400;
			const debe = lineas
				.filter((linea) => linea.lado === 'DEBE')
				.reduce((suma, linea) => suma + (linea.montoRegla === 'TOTAL' ? total : costoFifo), 0);
			const haber = lineas
				.filter((linea) => linea.lado === 'HABER')
				.reduce(
					(suma, linea) => suma + (
						linea.montoRegla === 'COSTO_FIFO'
							? costoFifo
							: linea.rolCuenta === 'CXC_CLIENTES'
								? aplicado
								: linea.rolCuenta === 'ANTICIPOS_CLIENTES'
									? saldo
									: reembolsado
					),
					0,
				);
			expect(debe).toBe(haber);
		}
	});

	it('define plantillas compensatorias que invierten cada línea original', () => {
		const pares = [
			['ANTICIPO_CLIENTE_APLICADO', 'ANTICIPO_CLIENTE_APLICACION_REVERSADA'],
			['ANTICIPO_PROVEEDOR_APLICADO', 'ANTICIPO_PROVEEDOR_APLICACION_REVERSADA'],
			['MERMA_INVENTARIO', 'MERMA_INVENTARIO_REVERSADA'],
		] as const;

		for (const [original, reverso] of pares) {
			const originalLineas = PLANTILLAS_DEFAULT.filter((linea) => linea.evento === original);
			const reversoLineas = PLANTILLAS_DEFAULT.filter((linea) => linea.evento === reverso);
			const firma = (linea: (typeof originalLineas)[number], lado: 'DEBE' | 'HABER') =>
				`${lado}:${linea.rolCuenta}:${linea.montoRegla}:${linea.condicion ?? ''}`;
			const ladoOpuesto = (lado: 'DEBE' | 'HABER') => (lado === 'DEBE' ? 'HABER' : 'DEBE');

			expect(reversoLineas.map((linea) => firma(linea, linea.lado)).sort()).toEqual(
				originalLineas.map((linea) => firma(linea, ladoOpuesto(linea.lado))).sort(),
			);
		}
	});

	it('siembra todas las líneas de plantilla como datos globales', async () => {
		const { tx, llamadasPlantillas } = crearTxMock();
		const resultado = await seedPlantillasGlobales(tx);
		expect(resultado.plantillas).toBe(PLANTILLAS_DEFAULT.length);
		expect(llamadasPlantillas).toHaveLength(PLANTILLAS_DEFAULT.length);
		for (const llamada of llamadasPlantillas) {
			expect(JSON.stringify(llamada.where)).toContain('evento');
			expect(JSON.stringify(llamada.where)).toContain('orden');
		}
	});
});
