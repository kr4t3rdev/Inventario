import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { anularAjusteAction, createAjusteAction, getStockParaAjusteAction } from '@/features/inventario/actions-ajustes';
import { aplicarAjuste, versionStockAjuste } from '@/features/inventario/services/ajuste-inventario';
import { runWithTenantContext } from '@/lib/db/tenant-context';
import { prisma } from '@/lib/prisma';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';

const { auth } = vi.hoisted(() => ({ auth: { user: null as AuthenticatedUser | null } }));
vi.mock('@/lib/server-actions/get-current-user', () => ({ getCurrentUser: async () => auth.user }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const dbUrl = assertDisposableDatabase(process.env);

describe('Reversión del ajuste de inventario', () => {
	const nombre = `r03-ajuste-${randomUUID()}`;
	let tenantId: string;
	let userId: string;
	let almacenId: string;
	let categoriaId: string;
	let general: string;
	let estante: string;

	beforeAll(async () => {
		const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
			SELECT current_database() AS "databaseName", current_user AS "roleName",
				inet_server_port() AS "serverPort"`;
		assertDisposableDatabaseIdentity(identity, process.env);
		({ tenantId } = await prisma.tenant.create({ data: { nombre, slug: nombre } }));
		({ userId } = await prisma.user.create({ data: { name: nombre, email: `${nombre}@test.local`, password: 'fixture' } }));
		({ catId: categoriaId } = await prisma.categoria.create({ data: { tenantId, nombre } }));
		({ almacenId } = await prisma.almacen.create({ data: { tenantId, nombre } }));
		({ id: general } = await prisma.ubicacion.create({ data: { tenantId, almacenId, nombre: 'General', tipo: 'HOJA' } }));
		({ id: estante } = await prisma.ubicacion.create({ data: { tenantId, almacenId, nombre: 'Estante', tipo: 'HOJA' } }));
		auth.user = { userId, tenantId, name: nombre, email: `${nombre}@test.local`,
			role: 'regularUser', tenantRole: 'manager', isActive: true, planFeatures: { 'ajustes-inventario': true } };
	});

	afterAll(async () => {
		if (tenantId) {
			const where = { tenantId };
			// Solo datos sintéticos en la base comprobada; la protección vuelve en el mismo commit.
			await prisma.$transaction(async (tx) => {
				await tx.$executeRaw`ALTER TABLE "StockMoveLine" DISABLE TRIGGER "stock_move_line_no_delete"`;
				await tx.stockMoveLine.deleteMany({ where });
				await tx.$executeRaw`ALTER TABLE "StockMoveLine" ENABLE TRIGGER "stock_move_line_no_delete"`;
			});
			await prisma.ajusteInventario.deleteMany({ where });
			await prisma.stockUbicacionDetalle.deleteMany({ where });
			await prisma.stockUbicacion.deleteMany({ where });
			await prisma.producto.deleteMany({ where });
			await prisma.ubicacion.deleteMany({ where });
			await prisma.almacen.deleteMany({ where });
			await prisma.categoria.deleteMany({ where });
			await prisma.tenant.delete({ where });
		}
		if (userId) await prisma.user.deleteMany({ where: { userId } });
		await prisma.$disconnect();
	});

	async function crearAjuste(diferencia: number, hoja: string) {
		const cantidad = 10 + diferencia;
		const producto = await prisma.producto.create({
			data: { tenantId, categoriaId, almacenId, nombre, stock: cantidad, precioVenta: 500, precioCosto: 100 },
		});
		const productoId = producto.id;
		const saldo = await prisma.stockUbicacion.create({
			data: { tenantId, productoId, tipoUbicacion: 'almacen', ubicacionId: almacenId, cantidad, cantidadDisponible: cantidad },
		});
		await prisma.stockUbicacionDetalle.createMany({ data: [general, estante].map((ubicacionHijaId) => {
			const cantidad = 5 + (ubicacionHijaId === hoja ? diferencia : 0);
			return { tenantId, productoId, almacenId, ubicacionHijaId, cantidad, cantidadDisponible: cantidad };
		}) });
		const ajuste = await prisma.ajusteInventario.create({
			data: { tenantId, productoId, tipoUbicacion: 'almacen', ubicacionId: almacenId, ubicacionHijaId: hoja,
				motivo: 'DANO', cantidadTeorica: 5, cantidadContada: 5 + diferencia, diferencia,
				costoUnitario: 100, costoTotal: diferencia * 100, creadoPorId: userId },
		});
		await prisma.stockMoveLine.create({
			data: { tenantId, productoTenantId: tenantId, productoId, tipoOrigen: 'AJUSTE', origenId: ajuste.id,
				tipoUbicacion: 'almacen', ubicacionId: almacenId, ubicacionHijaId: hoja, ubicacionHijaKey: hoja,
				cantidad: diferencia, costoUnitario: 100, costoTotal: diferencia * 100, secuencia: 'AJUSTE-0', creadoPorId: userId },
		});
		return { ajuste, saldo, productoId };
	}

	it('aplica un envío móvil concurrente una vez y rechaza una versión desactualizada', async () => {
		const { saldo, productoId } = await crearAjuste(2, general);
		const input = {
			productoId, ubicacionId: almacenId, tipoUbicacion: 'almacen' as const,
			motivo: 'SOBRANTE' as const, cantidadContada: 13,
		};
		const operacion = { id: randomUUID(), versionStock: versionStockAjuste(saldo) };
		const user = auth.user!;
		const enviar = (datos = input, recibo = operacion) =>
			runWithTenantContext(tenantId, () => aplicarAjuste(datos, user, recibo));

		const [primero, duplicado] = await Promise.all([enviar(), enviar()]);
		expect(duplicado.id).toBe(primero.id);
		expect(await prisma.stockMoveLine.count({ where: { tenantId, origenId: primero.id } })).toBe(1);
		await expect(enviar({ ...input, cantidadContada: 15 }))
			.rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
		await expect(enviar({ ...input, cantidadContada: 14 }, { ...operacion, id: randomUUID() }))
			.rejects.toMatchObject({ code: 'STOCK_CAMBIO' });
		expect((await prisma.stockUbicacion.findUniqueOrThrow({ where: { id: saldo.id } })).cantidad).toBe(13);
		expect(await prisma.ajusteInventario.count({ where: { tenantId, productoId } })).toBe(2);
	});

	it('rechaza uno de dos ajustes distintos basados en la misma versión de stock', async () => {
		const { saldo, productoId } = await crearAjuste(2, general);
		const versionStock = versionStockAjuste(saldo);
		const intentos = [13, 14].map(cantidadContada => ({
			input: {
				productoId, ubicacionId: almacenId, tipoUbicacion: 'almacen' as const,
				motivo: 'SOBRANTE' as const, cantidadContada,
			},
			operacion: { id: randomUUID(), versionStock },
		}));
		const enviar = ({ input, operacion }: typeof intentos[number]) =>
			runWithTenantContext(tenantId, () => aplicarAjuste(input, auth.user!, operacion));

		const resultados = await Promise.allSettled(intentos.map(enviar));
		const ganador = resultados.findIndex(resultado => resultado.status === 'fulfilled');
		expect(ganador).toBeGreaterThanOrEqual(0);
		expect(resultados[1 - ganador]).toMatchObject({
			status: 'rejected', reason: { code: expect.stringMatching(/^(CONFLICT|STOCK_CAMBIO)$/) },
		});
		await expect(enviar(intentos[1 - ganador])).rejects.toMatchObject({ code: 'STOCK_CAMBIO' });
		const recibo = await enviar(intentos[ganador]);
		expect(resultados[ganador]).toMatchObject({ status: 'fulfilled', value: { id: recibo.id } });
		expect(await prisma.stockMoveLine.count({ where: { tenantId, origenId: recibo.id } })).toBe(1);
		expect(await prisma.ajusteInventario.count({ where: { tenantId, productoId } })).toBe(2);
		const actual = await prisma.stockUbicacion.findUniqueOrThrow({ where: { id: saldo.id } });
		expect(actual.cantidad).toBe(intentos[ganador].input.cantidadContada);
	});

	it('#07 aplica una compensación con dos reversiones en contienda', async () => {
		const { ajuste, saldo } = await crearAjuste(3, general);
		const barrera = new Client({ connectionString: dbUrl });
		await barrera.connect();
		await barrera.query('BEGIN');
		await barrera.query('SELECT id FROM "AjusteInventario" WHERE id = $1 FOR UPDATE', [ajuste.id]);
		const intentos = Promise.all([anularAjusteAction(ajuste.id), anularAjusteAction(ajuste.id)]);
		let pendientes = 0;
		try {
			for (let i = 0; i < 120 && pendientes < 2; i++) {
				await barrera.query('SELECT pg_stat_clear_snapshot()');
				const { rows } = await barrera.query(`SELECT count(*)::int AS n FROM pg_stat_activity
					WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()`);
				pendientes = rows[0].n;
				if (pendientes < 2) await wait(20);
			}
		} finally {
			await barrera.query('ROLLBACK');
			await barrera.end();
		}

		const resultados = await intentos;
		expect(pendientes).toBe(2);
		expect(resultados.filter((r) => r.success)).toHaveLength(1);
		expect(resultados.find((r) => !r.success)).toMatchObject({ error: { code: 'AJUSTE_NO_ANULABLE' } });
		expect((await prisma.stockUbicacion.findUniqueOrThrow({ where: { id: saldo.id } })).cantidad).toBe(10);
		expect(await prisma.stockMoveLine.count({ where: { tenantId, origenId: ajuste.id, secuencia: 'REV-AJUSTE-0' } })).toBe(1);
	});

	it('#08 repone el Estante original y no modifica General', async () => {
		const { ajuste, saldo, productoId } = await crearAjuste(-2, estante);
		expect(await anularAjusteAction(ajuste.id)).toMatchObject({ success: true });

		const hojas = await prisma.stockUbicacionDetalle.findMany({ where: { tenantId, productoId } });
		expect(hojas.map((h) => [h.ubicacionHijaId, h.cantidad])).toEqual(expect.arrayContaining([[general, 5], [estante, 5]]));
		expect((await prisma.stockUbicacion.findUniqueOrThrow({ where: { id: saldo.id } })).cantidad).toBe(10);
		const movimiento = await prisma.stockMoveLine.findFirstOrThrow({ where: { tenantId, origenId: ajuste.id, secuencia: 'REV-AJUSTE-0' } });
		expect({ ...movimiento, costoUnitario: Number(movimiento.costoUnitario) }).toMatchObject({ ubicacionHijaId: estante, cantidad: 2, costoUnitario: 100 });
	});
	it('revierte el estado y el asiento físico si la hoja no tiene saldo para anular', async () => {
		const { ajuste, saldo, productoId } = await crearAjuste(3, estante);
		const where = { tenantId, productoId };
		await prisma.stockUbicacionDetalle.updateMany({
			where: { ...where, ubicacionHijaId: estante }, data: { cantidad: 2, cantidadDisponible: 2 },
		});
		await prisma.stockUbicacionDetalle.updateMany({
			where: { ...where, ubicacionHijaId: general }, data: { cantidad: 11, cantidadDisponible: 11 },
		});
		expect(await anularAjusteAction(ajuste.id)).toMatchObject({ success: false, error: { code: 'STOCK_INSUFICIENTE' } });
		expect((await prisma.ajusteInventario.findFirstOrThrow({ where: { tenantId, id: ajuste.id } })).estado).toBe('APLICADO');
		expect((await prisma.stockUbicacion.findUniqueOrThrow({ where: { id: saldo.id } })).cantidad).toBe(13);
		expect(await prisma.stockMoveLine.count({ where: { tenantId, origenId: ajuste.id, secuencia: 'REV-AJUSTE-0' } })).toBe(0);
	});

	it.each(['origenMermaId','origenValeId','origenConteoId'] as const)('no anula un espejo %s desde ajustes manuales', async campo => {
		const { ajuste, saldo } = await crearAjuste(-2, estante);
		await prisma.ajusteInventario.update({ where: { id: ajuste.id }, data: { [campo]: randomUUID() } });
		expect(await anularAjusteAction(ajuste.id)).toMatchObject({ success: false, error: { code: 'AJUSTE_DERIVADO' } });
		expect(await prisma.ajusteInventario.findUniqueOrThrow({ where: { id: ajuste.id } })).toMatchObject({ estado: 'APLICADO' });
		expect(await prisma.stockUbicacion.findUniqueOrThrow({ where: { id: saldo.id } })).toMatchObject({ cantidad: 8 });
		expect(await prisma.stockMoveLine.count({ where: { tenantId, origenId: ajuste.id } })).toBe(1);
	});

	async function productoDosHojas() {
		const { id: productoId } = await prisma.producto.create({ data: { tenantId, categoriaId, almacenId,
			nombre, stock: 20, precioVenta: 500, precioCosto: 100 } });
		const saldo = await prisma.stockUbicacion.create({ data: { tenantId, productoId, tipoUbicacion: 'almacen',
			ubicacionId: almacenId, cantidad: 20, cantidadReservada: 2, cantidadDisponible: 18 } });
		await prisma.stockUbicacionDetalle.createMany({ data: [general, estante].map((ubicacionHijaId) => {
			const reserva = ubicacionHijaId === general ? 2 : 0;
			return { tenantId, productoId, almacenId, ubicacionHijaId, cantidad: 10, cantidadReservada: reserva, cantidadDisponible: 10-reserva };
		}) });
		const hojas = () => Promise.all([general, estante].map(ubicacionHijaId =>
			prisma.stockUbicacionDetalle.findFirstOrThrow({ where: { tenantId, productoId, ubicacionHijaId } })));
		return { productoId, saldo, hojas };
	}

	it('ajuste negativo multíhoja registra cada delta y anula en las mismas hojas', async () => {
		const f = await productoDosHojas();
		const r = await createAjusteAction({ productoId: f.productoId, tipoUbicacion: 'almacen', ubicacionId: almacenId,
			motivo: 'DANO', cantidadContada: 7 });
		expect(r.success).toBe(true);
		const id = (r as { data?: { id: string } }).data!.id;
		const kardex = () => prisma.stockMoveLine.findMany({ where: { tenantId, tipoOrigen: 'AJUSTE', origenId: id } });
		expect(await kardex()).toHaveLength(2);
		expect((await kardex()).every(m => m.ubicacionHijaId && /-HOJA-\d+$/.test(m.secuencia))).toBe(true);
		expect((await anularAjusteAction(id)).success).toBe(true);
		expect(await f.hojas()).toMatchObject([{ cantidad: 10, cantidadReservada: 2, cantidadDisponible: 8 },
			{ cantidad: 10, cantidadReservada: 0, cantidadDisponible: 10 }]);
		expect(await kardex()).toHaveLength(4);
	});

	it('no compensa una entrada en General usando saldo de otra hoja', async () => {
		const f = await productoDosHojas();
		const r = await createAjusteAction({ productoId: f.productoId, tipoUbicacion: 'almacen', ubicacionId: almacenId,
			motivo: 'SOBRANTE', cantidadContada: 24 });
		expect(r.success).toBe(true);
		const id = (r as { data?: { id: string } }).data!.id;
		await prisma.stockUbicacionDetalle.updateMany({ where: { tenantId, productoId: f.productoId, ubicacionHijaId: general },
			data: { cantidad: 4, cantidadDisponible: 2 } });
		await prisma.stockUbicacionDetalle.updateMany({ where: { tenantId, productoId: f.productoId, ubicacionHijaId: estante },
			data: { cantidad: 20, cantidadDisponible: 20 } });
		expect(await anularAjusteAction(id)).toMatchObject({ success: false, error: { code: 'STOCK_INSUFICIENTE' } });
		expect(await prisma.ajusteInventario.findUniqueOrThrow({ where: { id } })).toMatchObject({ estado: 'APLICADO' });
		expect(await prisma.stockUbicacion.findUniqueOrThrow({ where: { id: f.saldo.id } })).toMatchObject({ cantidad: 24 });
		expect(await prisma.stockMoveLine.count({ where: { tenantId, origenId: id } })).toBe(1);
	});

	it('dos ajustes absolutos de la misma versión no acumulan diferencias obsoletas', async () => {
		const f = await productoDosHojas();
		const barrera = new Client({ connectionString: dbUrl });
		await barrera.connect();
		await barrera.query('BEGIN');
		await barrera.query('SELECT id FROM "StockUbicacion" WHERE id = $1 FOR UPDATE', [f.saldo.id]);
		const ajustar = (cantidadContada: number) => createAjusteAction({ productoId: f.productoId,
			tipoUbicacion: 'almacen', ubicacionId: almacenId, motivo: 'DANO', cantidadContada });
		const bloqueadas = async (n: number) => {
			for (let i = 0; i < 150; i++) {
				await barrera.query('SELECT pg_stat_clear_snapshot()');
				const { rows } = await barrera.query(`SELECT count(*)::int AS n FROM pg_stat_activity
					WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()
					AND query LIKE '%"StockUbicacion"%'`);
				if (rows[0].n >= n) return;
				await wait(20);
			}
			throw new Error('No se observaron ambas escrituras de saldo');
		};
		try {
			const primero = ajustar(18); await bloqueadas(1);
			const segundo = ajustar(17); await bloqueadas(2);
			await barrera.query('ROLLBACK');
			const [a,b] = await Promise.all([primero, segundo]);
			expect(a.success).toBe(true);
			expect(b).toMatchObject({ success: false, error: { code: 'CONFLICT' } });
			expect(await prisma.stockUbicacion.findUniqueOrThrow({ where: { id: f.saldo.id } }))
				.toMatchObject({ cantidad: 18, cantidadReservada: 2, cantidadDisponible: 16 });
			expect(await prisma.ajusteInventario.count({ where: { tenantId, productoId: f.productoId } })).toBe(1);
		} finally { await barrera.query('ROLLBACK'); await barrera.end(); }
	});

	it.each(['consulta','alta','anulación'] as const)('rechaza %s contra PV de otro tenant', async operacion => {
		const f = await productoDosHojas();
		const otro = await prisma.tenant.create({ data: { nombre: randomUUID(), slug: randomUUID() } });
		const pv = await prisma.puntoDeVenta.create({ data: { tenantId: otro.tenantId, nombre: 'PV ajeno' } });
		try {
			const ubicacion = { productoId: f.productoId, tipoUbicacion: 'punto_venta' as const, ubicacionId: pv.pvId };
			if (operacion === 'consulta') expect(await getStockParaAjusteAction(ubicacion)).toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
			else if (operacion === 'alta') expect(await createAjusteAction({ ...ubicacion, motivo: 'SOBRANTE', cantidadContada: 5 }))
				.toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
			else {
				const a = await prisma.ajusteInventario.create({ data: { ...ubicacion, tenantId, motivo: 'DANO',
					cantidadTeorica: 2, cantidadContada: 1, diferencia: -1, costoUnitario: 100, costoTotal: -100 } });
				expect(await anularAjusteAction(a.id)).toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
				expect(await prisma.ajusteInventario.findUniqueOrThrow({ where: { id: a.id } })).toMatchObject({ estado: 'APLICADO' });
			}
			expect(await prisma.stockUbicacion.count({ where: { tenantId, productoId: f.productoId, ubicacionId: pv.pvId } })).toBe(0);
		} finally { await prisma.puntoDeVenta.delete({ where: { pvId: pv.pvId } }); await prisma.tenant.delete({ where: { tenantId: otro.tenantId } }); }
	});

	it('un PV propio sin saldo previo permite ajuste positivo y compensación exacta', async () => {
		const f = await productoDosHojas();
		const pv = await prisma.puntoDeVenta.create({ data: { tenantId, nombre: randomUUID() } });
		try {
			const ubicacion = { productoId: f.productoId, tipoUbicacion: 'punto_venta' as const, ubicacionId: pv.pvId };
			const r = await createAjusteAction({ ...ubicacion, motivo: 'SOBRANTE', cantidadContada: 3 });
			expect(r.success).toBe(true);
			const id = (r as { data?: { id: string } }).data!.id;
			expect(await prisma.stockUbicacion.findFirstOrThrow({ where: { tenantId, ...ubicacion } })).toMatchObject({ cantidad: 3 });
			expect((await anularAjusteAction(id)).success).toBe(true);
			expect(await prisma.stockUbicacion.findFirstOrThrow({ where: { tenantId, ...ubicacion } })).toMatchObject({ cantidad: 0 });
		} finally { await prisma.puntoDeVenta.delete({ where: { pvId: pv.pvId } }); }
	});

});
