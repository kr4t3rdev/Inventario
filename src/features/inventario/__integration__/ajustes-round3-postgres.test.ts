import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { anularAjusteAction } from '@/features/inventario/actions-ajustes';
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
		expect(await prisma.stockMoveLine.findFirst({ where: { tenantId, origenId: ajuste.id, secuencia: 'REV-AJUSTE-0' } }))
			.toMatchObject({ ubicacionHijaId: estante, cantidad: 2, costoUnitario: 100 });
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

});
