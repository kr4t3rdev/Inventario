import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { getTransferenciasAction, getTransferenciaByIdAction, createTransferenciaAction, completarTransferenciaAction, deleteTransferenciaAction, updateTransferenciaAction } from '../actions';
import { prisma } from '@/lib/prisma';
import { DELETE as cancelarMobile, GET as detalleLegacy } from '@/app/api/mobile/transfers/[id]/route';
import { GET as listaLegacy } from '@/app/api/mobile/transfers/route';
import { GET as listaV1 } from '@/app/api/mobile/v1/transferencias/route';
import { GET as detalleV1 } from '@/app/api/mobile/v1/transferencias/[id]/route';
import { runWithTenantContext } from '@/lib/db/tenant-context';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';

const { auth } = vi.hoisted(() => ({ auth: { user: null as AuthenticatedUser | null } }));
vi.mock('@/lib/server-actions/get-current-user', () => ({ getCurrentUser: async () => auth.user }));
vi.mock('@/lib/auth-middleware', () => ({ authenticateUser: async () => ({ user: auth.user }) }));
vi.mock('@/lib/notificaciones-utils', () => ({ notificarTransferencia: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const dbUrl = assertDisposableDatabase(process.env);

describe('Traslados R2 con PostgreSQL', () => {
	const nombre = `r02-traslado-${randomUUID()}`;
	let tenantId: string, userId: string, categoriaId: string;
	let origenId: string, destinoId: string, origenHoja: string, destinoHoja: string, pvOrigen: string, pvDestino: string;

	beforeAll(async () => {
		const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
			SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
		assertDisposableDatabaseIdentity(identity, process.env);
		({ tenantId } = await prisma.tenant.create({ data: { nombre, slug: nombre } }));
		({ userId } = await prisma.user.create({ data: { name: nombre, email: `${nombre}@test.local`, password: 'fixture' } }));
		({ catId: categoriaId } = await prisma.categoria.create({ data: { tenantId, nombre } }));
		({ almacenId: origenId } = await prisma.almacen.create({ data: { tenantId, nombre: 'Origen' } }));
		({ almacenId: destinoId } = await prisma.almacen.create({ data: { tenantId, nombre: 'Destino' } }));
		({ pvId: pvOrigen } = await prisma.puntoDeVenta.create({ data: { tenantId, nombre: 'PV origen' } }));
		({ pvId: pvDestino } = await prisma.puntoDeVenta.create({ data: { tenantId, nombre: 'PV destino' } }));
		({ id: origenHoja } = await prisma.ubicacion.create({ data: { tenantId, almacenId: origenId, nombre: 'General', tipo: 'HOJA' } }));
		({ id: destinoHoja } = await prisma.ubicacion.create({ data: { tenantId, almacenId: destinoId, nombre: 'General', tipo: 'HOJA' } }));
		auth.user = { userId, tenantId, name: nombre, email: `${nombre}@test.local`, role: 'admin', tenantRole: 'manager', isActive: true };
	});

	afterAll(async () => {
		if (tenantId) {
			const where = { tenantId };
			await prisma.$transaction(async (tx) => {
				await tx.$executeRaw`ALTER TABLE "StockMoveLine" DISABLE TRIGGER "stock_move_line_no_delete"`;
				await tx.stockMoveLine.deleteMany({ where });
				await tx.$executeRaw`ALTER TABLE "StockMoveLine" ENABLE TRIGGER "stock_move_line_no_delete"`;
			});
			await prisma.transferencia.deleteMany({ where });
			await prisma.stockUbicacionDetalle.deleteMany({ where });
			await prisma.stockUbicacion.deleteMany({ where });
			await prisma.producto.deleteMany({ where });
			await prisma.ubicacion.deleteMany({ where });
			await prisma.puntoDeVenta.deleteMany({ where });
			await prisma.almacen.deleteMany({ where });
			await prisma.categoria.deleteMany({ where });
			await prisma.tenant.delete({ where });
		}
		if (userId) await prisma.user.deleteMany({ where: { userId } });
		await prisma.$disconnect();
	});

	async function fixture(estado: 'COMPLETADA' | 'EN_TRANSITO', conTrazas = false) {
		const completada = estado === 'COMPLETADA';
		const { id: productoId } = await prisma.producto.create({ data: {
			tenantId, categoriaId, almacenId: origenId, nombre, stock: 30, precioCosto: 100, precioVenta: 150,
		} });
		for (const [almacenId, ubicacionHijaId, cantidad] of [
			[origenId, origenHoja, completada ? 15 : 20],
			[destinoId, destinoHoja, completada ? 15 : 10],
		] as const) {
			await prisma.stockUbicacion.create({ data: { tenantId, productoId, tipoUbicacion: 'almacen', ubicacionId: almacenId, cantidad, cantidadDisponible: cantidad } });
			await prisma.stockUbicacionDetalle.create({ data: { tenantId, productoId, almacenId, ubicacionHijaId, cantidad, cantidadDisponible: cantidad } });
		}
		const hojas = conTrazas ? await Promise.all([origenId, destinoId].map(async almacenId => {
			const { id } = await prisma.ubicacion.create({ data: { tenantId, almacenId, nombre: randomUUID(), tipo: 'HOJA' } });
			await prisma.stockUbicacionDetalle.updateMany({ where: { tenantId, productoId, almacenId }, data: { cantidad: completada ? 10 : almacenId === origenId ? 15 : 5, cantidadDisponible: completada ? 10 : almacenId === origenId ? 15 : 5 } });
			await prisma.stockUbicacionDetalle.create({ data: { tenantId, productoId, almacenId, ubicacionHijaId: id, cantidad: 5, cantidadDisponible: 5 } });
			return id;
		})) : [];
		const { transferenciaId } = await prisma.transferencia.create({ data: {
			tenantId, productoId, origenId, destinoId, cantidad: completada ? 5 : 10, estado, costoUnitario: 100,
		} });
		if (completada) {
			for (const [ubicacionId, cantidad, secuencia] of [[origenId, -5, 'SALIDA-0'], [destinoId, 5, 'ENTRADA-0']] as const) {
				await prisma.stockMoveLine.create({ data: {
					tenantId, productoTenantId: tenantId, productoId, tipoOrigen: 'TRANSFERENCIA',
					origenId: transferenciaId, tipoUbicacion: 'almacen', ubicacionId, cantidad,
					secuencia: conTrazas ? secuencia + '-HOJA-0' : secuencia, costoUnitario: 100, costoTotal: Math.abs(cantidad) * 100, creadoPorId: userId,
					...(conTrazas ? { ubicacionHijaId: hojas[cantidad < 0 ? 0 : 1] } : {}),
				} });
			}
		}
		const editar = (cantidad: number) => updateTransferenciaAction({
			transferenciaId, productoId, cantidad, tipoOrigen: 'almacen', origenId, tipoDestino: 'almacen', destinoId,
		});
		const saldos = async () => Promise.all([origenId, destinoId].map(async (ubicacionId) =>
			(await prisma.stockUbicacion.findFirstOrThrow({ where: { tenantId, productoId, ubicacionId } })).cantidad));
		const documento = () => prisma.transferencia.findFirstOrThrow({ where: { tenantId, transferenciaId } });
		const kardex = () => prisma.stockMoveLine.findMany({ where: { tenantId, tipoOrigen: 'TRANSFERENCIA', origenId: transferenciaId } });
		return { transferenciaId, editar, saldos, documento, kardex, hojas };
	}

	async function carrera<A, B>(id: string, a: () => Promise<A>, b: () => Promise<B>) {
		const c = new Client({ connectionString: dbUrl });
		await c.connect();
		await c.query('BEGIN');
		await c.query('SELECT "transferenciaId" FROM "Transferencia" WHERE "transferenciaId" = $1 FOR UPDATE', [id]);
		const blocked = async (count: number) => {
			for (let j = 0; j < 150; j++) {
				await c.query('SELECT pg_stat_clear_snapshot()');
				const { rows } = await c.query(`SELECT count(*)::int AS n FROM pg_stat_activity
					WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()
					AND query LIKE '%"Transferencia"%'`);
				if (rows[0].n >= count) return;
				await wait(20);
			}
			throw new Error(`No se observaron ${count} transacciones esperando la fila`);
		};
		try {
			const primera = a();
			await blocked(1);
			const segunda = b();
			await blocked(2);
			await c.query('ROLLBACK');
			return await Promise.all([primera, segunda] as const);
		} finally {
			await c.query('ROLLBACK');
			await c.end();
		}
	}

	it.each(['web', 'mobile'] as const)('reversión %s restaura las hojas históricas exactas', async canal => {
		const f = await fixture('COMPLETADA', true);
		const { productoId } = await f.documento();
		const cancelar = async () => canal === 'web'
			? (await deleteTransferenciaAction(f.transferenciaId)).success
			: (await cancelarMobile(new Request('http://localhost/api/mobile/transfers/' + f.transferenciaId, { method: 'DELETE' }),
				{ params: Promise.resolve({ id: f.transferenciaId }) })).status === 200;
		const detalle = async () => Promise.all([origenHoja, destinoHoja, ...f.hojas].map(async ubicacionHijaId =>
			(await prisma.stockUbicacionDetalle.findFirstOrThrow({ where: { tenantId, productoId, ubicacionHijaId } })).cantidad));
		expect(await detalle()).toEqual([10, 10, 5, 5]);
		expect(await cancelar()).toBe(true);
		expect(await f.saldos()).toEqual([20, 10]);
		expect(await detalle()).toEqual([10, 10, 10, 0]);
		expect(await cancelar()).toBe(true);
		expect(await detalle()).toEqual([10, 10, 10, 0]);
		expect(await f.kardex()).toHaveLength(4);
	});

	it('bloquea la reversión si la hoja histórica de destino está reservada, aunque otra tenga disponible', async () => {
		const f = await fixture('COMPLETADA', true);
		const { productoId } = await f.documento();
		await prisma.stockUbicacion.updateMany({ where: { tenantId, productoId, ubicacionId: destinoId },
			data: { cantidadReservada: 5, cantidadDisponible: 10 } });
		await prisma.stockUbicacionDetalle.updateMany({ where: { tenantId, productoId, ubicacionHijaId: f.hojas[1] },
			data: { cantidadReservada: 5, cantidadDisponible: 0 } });
		const response = await cancelarMobile(new Request('http://localhost/api/mobile/transfers/' + f.transferenciaId, { method: 'DELETE' }),
			{ params: Promise.resolve({ id: f.transferenciaId }) });
		expect(response.status).toBe(409);
		expect(await f.documento()).toMatchObject({ estado: 'COMPLETADA', deletedAt: null });
		expect(await f.saldos()).toEqual([15, 15]);
		expect(await f.kardex()).toHaveLength(2);
		expect(await prisma.stockUbicacionDetalle.findFirstOrThrow({ where: { tenantId, productoId, ubicacionHijaId: f.hojas[0] } }))
			.toMatchObject({ cantidad: 5, cantidadDisponible: 5 });
	});

	it.each(['directo', 'recepciones'] as const)('registra las hojas realmente movidas en %s y permite anular o editar sin perderlas', async flujo => {
		const f = await fixture('EN_TRANSITO', true);
		const { productoId } = await f.documento();
		const detalle = async () => Promise.all([origenHoja, destinoHoja, ...f.hojas].map(async ubicacionHijaId =>
			(await prisma.stockUbicacionDetalle.findFirstOrThrow({ where: { tenantId, productoId, ubicacionHijaId } })).cantidad));
		expect(await detalle()).toEqual([15, 5, 5, 5]);
		let id = f.transferenciaId;
		if (flujo === 'directo') {
			expect((await createTransferenciaAction({ productos: [{ productoId, cantidad: 18 }], tipoOrigen: 'almacen', origenId,
				tipoDestino: 'almacen', destinoId, estado: 'COMPLETADA' })).success).toBe(true);
			id = (await prisma.transferencia.findFirstOrThrow({ where: { tenantId, productoId, estado: 'COMPLETADA' } })).transferenciaId;
		} else {
			await prisma.transferencia.updateMany({ where: { tenantId, transferenciaId: id }, data: { cantidad: 18 } });
			for (const cantidadRecibida of [6, 12]) {
				const input = { transferenciaId: id, cantidadRecibida, claveRecepcion: randomUUID() };
				const respuesta = await completarTransferenciaAction(input);
				expect(respuesta.success).toBe(true);
				expect(await completarTransferenciaAction(input)).toEqual(respuesta);
			}
		}
		const kardex = () => prisma.stockMoveLine.findMany({ where: { tenantId, tipoOrigen: 'TRANSFERENCIA', origenId: id } });
		const movimientos = await kardex();
		expect(movimientos.filter(m => m.cantidad < 0).length).toBeGreaterThanOrEqual(2);
		expect(movimientos.every(m => m.ubicacionHijaId && /-HOJA-\d+$/.test(m.secuencia))).toBe(true);
		expect((await updateTransferenciaAction({ transferenciaId: id, productoId, cantidad: 16, tipoOrigen: 'almacen', origenId,
			tipoDestino: 'almacen', destinoId })).success).toBe(true);
		expect((await deleteTransferenciaAction(id)).success).toBe(true);
		expect(await detalle()).toEqual([15, 5, 5, 5]);
		const balance = new Map<string, number>();
		for (const m of await kardex()) balance.set(m.ubicacionHijaId!, (balance.get(m.ubicacionHijaId!) ?? 0) + m.cantidad);
		expect([...balance.values()].every(v => v === 0)).toBe(true);
	});

	it('edición de solo origen conserva las trazas y reserva del destino intacto', async () => {
		const f = await fixture('COMPLETADA', true);
		const { productoId } = await f.documento();
		await prisma.stockUbicacion.create({ data: { tenantId, productoId, tipoUbicacion: 'punto_venta', ubicacionId: pvOrigen, cantidad: 10, cantidadDisponible: 10 } });
		await prisma.stockUbicacion.updateMany({ where: { tenantId, productoId, ubicacionId: destinoId }, data: { cantidadReservada: 5, cantidadDisponible: 10 } });
		await prisma.stockUbicacionDetalle.updateMany({ where: { tenantId, productoId, ubicacionHijaId: f.hojas[1] }, data: { cantidadReservada: 5, cantidadDisponible: 0 } });
		expect((await updateTransferenciaAction({ transferenciaId: f.transferenciaId, productoId, cantidad: 5,
			tipoOrigen: 'punto_venta', origenId: pvOrigen, tipoDestino: 'almacen', destinoId })).success).toBe(true);
		expect(await f.saldos()).toEqual([20, 15]);
		expect((await f.kardex()).filter(m => m.ubicacionId === destinoId)).toHaveLength(1);
		expect(await prisma.stockUbicacionDetalle.findFirstOrThrow({ where: { tenantId, productoId, ubicacionHijaId: f.hojas[1] } }))
			.toMatchObject({ cantidad: 5, cantidadReservada: 5, cantidadDisponible: 0 });
		expect(await deleteTransferenciaAction(f.transferenciaId)).toMatchObject({ success: false });
		expect(await f.documento()).toMatchObject({ estado: 'COMPLETADA', deletedAt: null });
	});

	it('recepciones cruzadas concurrentes conservan los dos documentos y los saldos', async () => {
		const f = await fixture('EN_TRANSITO');
		const { productoId } = await f.documento();
		const inversa = await prisma.transferencia.create({ data: {
			tenantId, productoId, origenId: destinoId, destinoId: origenId, cantidad: 4, estado: 'EN_TRANSITO', costoUnitario: 100,
		} });
		const holder = new Client({ connectionString: dbUrl });
		await holder.connect();
		const suffix = randomUUID().replaceAll('-', ''), key = Math.floor(Math.random() * 1000000000);
		const fn = 'cross_barrier_' + suffix, tr = 'cross_trigger_' + suffix;
		let pending: Promise<unknown>[] = [];
		try {
			await holder.query(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
				IF NEW."tenantId" = TG_ARGV[0] AND NEW."cantidad" < OLD."cantidad" THEN PERFORM pg_advisory_xact_lock(${key}); END IF; RETURN NEW; END; $$`);
			expect(tenantId).toMatch(/^[a-zA-Z0-9_-]+$/);
			await holder.query(`CREATE TRIGGER ${tr} AFTER UPDATE ON "StockUbicacion" FOR EACH ROW EXECUTE FUNCTION ${fn}('${tenantId}')`);
			await holder.query('SELECT pg_advisory_lock($1)', [key]);
			pending = [f.transferenciaId, inversa.transferenciaId].map(transferenciaId =>
				completarTransferenciaAction({ transferenciaId, claveRecepcion: randomUUID() }));
			await vi.waitFor(async () => {
				const { rows } = await holder.query(`SELECT count(*)::int n FROM pg_stat_activity WHERE datname = current_database()
					AND wait_event_type = 'Lock' AND (query LIKE '%"StockUbicacion"%' OR query LIKE '%"Producto"%')`);
				expect(rows[0].n).toBe(2);
			}, { timeout: 4000 });
			await holder.query('SELECT pg_advisory_unlock($1)', [key]);
			expect(await Promise.all(pending)).toEqual([expect.objectContaining({ success: true }), expect.objectContaining({ success: true })]);
			expect(await f.saldos()).toEqual([14, 16]);
			expect(await prisma.transferencia.count({ where: { tenantId, productoId, estado: 'COMPLETADA' } })).toBe(2);
		} finally {
			await holder.query('SELECT pg_advisory_unlock_all()');
			await Promise.allSettled(pending);
			await holder.query(`DROP TRIGGER IF EXISTS ${tr} ON "StockUbicacion"; DROP FUNCTION IF EXISTS ${fn}()`);
			await holder.end();
		}
	});

	it('#04 conserva el saldo y el Kardex de la única edición ganadora', async () => {
		const f = await fixture('COMPLETADA');
		const [primera, segunda] = await carrera(f.transferenciaId, () => f.editar(6), () => f.editar(7));
		expect(primera.success).toBe(true);
		expect(segunda).toMatchObject({ success: false, error: { code: 'CONFLICT' } });
		expect(await f.documento()).toMatchObject({ estado: 'COMPLETADA', cantidad: 6 });
		expect(await f.saldos()).toEqual([14, 16]);
		expect(await f.kardex()).toHaveLength(6);
	});

	it('#05 cancela sin reponer una segunda vez al llegar una edición obsoleta', async () => {
		const f = await fixture('COMPLETADA');
		const [cancelada, editada] = await carrera(f.transferenciaId, () => deleteTransferenciaAction(f.transferenciaId), () => f.editar(7));
		expect(cancelada.success).toBe(true);
		expect(editada).toMatchObject({ success: false, error: { code: 'CONFLICT' } });
		expect(await f.documento()).toMatchObject({ estado: 'CANCELADA', cantidad: 5 });
		expect(await f.saldos()).toEqual([20, 10]);
		expect(await f.kardex()).toHaveLength(4);
	});

	it('#06 reintenta dos recepciones simultáneas sin duplicar ni perder la primera', async () => {
		const f = await fixture('EN_TRANSITO');
		const args = { transferenciaId: f.transferenciaId, cantidadRecibida: 4, claveRecepcion: randomUUID() };
		const accion = () => completarTransferenciaAction(args);
		const [primera, segunda] = await carrera(f.transferenciaId, accion, accion);
		expect(primera.success).toBe(true);
		expect(segunda).toEqual(primera);
		expect(await accion()).toEqual(primera);
		expect(await completarTransferenciaAction({ ...args, cantidadRecibida: 2 })).toMatchObject({ success: false, error: { code: 'CONFLICT' } });
		expect(await f.documento()).toMatchObject({ estado: 'PARCIAL', cantidadRecibida: 4 });
		expect(await f.saldos()).toEqual([16, 14]);
		expect(await f.kardex()).toHaveLength(2);
		// Una entrega legítima del mismo importe conserva una clave distinta.
		expect((await completarTransferenciaAction({ ...args, claveRecepcion: randomUUID() })).success).toBe(true);
		expect(await f.documento()).toMatchObject({ estado: 'PARCIAL', cantidadRecibida: 8 });
		expect(await f.saldos()).toEqual([12, 18]);
		expect(await f.kardex()).toHaveLength(4);
	});

	it('cancelación móvil no revierte una versión anterior después de editar en web', async () => {
		const f = await fixture('COMPLETADA');
		const cancelar = () => cancelarMobile(new Request('http://localhost/api/mobile/transfers/' + f.transferenciaId, { method: 'DELETE' }), {
			params: Promise.resolve({ id: f.transferenciaId }),
		});
		const [editada, cancelada] = await carrera(f.transferenciaId, () => f.editar(7), cancelar);
		expect(editada.success).toBe(true);
		expect(await f.saldos()).toEqual([13, 17]);
		expect(cancelada.status).toBe(409);
		expect(await f.documento()).toMatchObject({ estado: 'COMPLETADA', cantidad: 7 });
		expect(await f.kardex()).toHaveLength(6);
		expect((await cancelar()).status).toBe(200);
		expect(await f.saldos()).toEqual([20, 10]);
	});

	it('reserva en destino bloquea cancelación móvil y conserva documento, saldo y Kardex', async () => {
		const f = await fixture('COMPLETADA');
		const { productoId } = await f.documento();
		await prisma.stockUbicacion.updateMany({
			where: { tenantId, productoId, ubicacionId: destinoId },
			data: { cantidadReservada: 12, cantidadDisponible: 3 },
		});
		await prisma.stockUbicacionDetalle.updateMany({
			where: { tenantId, productoId, almacenId: destinoId },
			data: { cantidadReservada: 12, cantidadDisponible: 3 },
		});
		const response = await cancelarMobile(new Request('http://localhost/api/mobile/transfers/' + f.transferenciaId, { method: 'DELETE' }), {
			params: Promise.resolve({ id: f.transferenciaId }),
		});
		expect(await f.documento()).toMatchObject({ estado: 'COMPLETADA', deletedAt: null });
		expect(await f.saldos()).toEqual([15, 15]);
		expect(await f.kardex()).toHaveLength(2);
		expect(await prisma.stockUbicacion.findFirstOrThrow({ where: { tenantId, productoId, ubicacionId: destinoId } }))
			.toMatchObject({ cantidad: 15, cantidadReservada: 12, cantidadDisponible: 3 });
		expect(response.status).toBe(409);
	});

	it('recepción parcial usa disponible, no consume la reserva y conserva físico en origen/destino', async () => {
		const f = await fixture('EN_TRANSITO');
		const { productoId } = await f.documento();
		for (const [almacenId, reservada, disponible] of [[origenId, 17, 3], [destinoId, 2, 8]] as const) {
			const data = { cantidadReservada: reservada, cantidadDisponible: disponible };
			await prisma.stockUbicacion.updateMany({ where: { tenantId, productoId, ubicacionId: almacenId }, data });
			await prisma.stockUbicacionDetalle.updateMany({ where: { tenantId, productoId, almacenId }, data });
		}
		const recibir = (cantidadRecibida: number) => completarTransferenciaAction({
			transferenciaId: f.transferenciaId, cantidadRecibida, claveRecepcion: randomUUID(),
		});
		expect(await recibir(4)).toMatchObject({ success: false, error: { code: 'STOCK_INSUFICIENTE' } });
		expect(await f.documento()).toMatchObject({ estado: 'EN_TRANSITO', cantidadRecibida: null });
		expect(await f.saldos()).toEqual([20, 10]);
		expect(await f.kardex()).toHaveLength(0);
		expect((await recibir(3)).success).toBe(true);
		expect(await f.documento()).toMatchObject({ estado: 'PARCIAL', cantidadRecibida: 3 });
		const saldos = async () => Promise.all([origenId, destinoId].map(ubicacionId =>
			prisma.stockUbicacion.findFirstOrThrow({ where: { tenantId, productoId, ubicacionId } })));
		const detalle = async () => Promise.all([origenId, destinoId].map(almacenId =>
			prisma.stockUbicacionDetalle.findFirstOrThrow({ where: { tenantId, productoId, almacenId } })));
		const esperado = [
			{ cantidad: 17, cantidadReservada: 17, cantidadDisponible: 0 },
			{ cantidad: 13, cantidadReservada: 2, cantidadDisponible: 11 },
		];
		expect(await saldos()).toMatchObject(esperado);
		expect(await detalle()).toMatchObject(esperado);
		expect((await f.kardex()).map(m => m.cantidad).sort((a,b) => a-b)).toEqual([-3, 3]);
		const cancel = await cancelarMobile(new Request('http://localhost/api/mobile/transfers/' + f.transferenciaId, { method: 'DELETE' }), {
			params: Promise.resolve({ id: f.transferenciaId }),
		});
		expect(cancel.status).toBe(200);
		const restaurado = [
			{ cantidad: 20, cantidadReservada: 17, cantidadDisponible: 3 },
			{ cantidad: 10, cantidadReservada: 2, cantidadDisponible: 8 },
		];
		expect(await saldos()).toMatchObject(restaurado);
		expect(await detalle()).toMatchObject(restaurado);
		expect((await f.kardex()).map(m => m.cantidad).sort((a,b) => a-b)).toEqual([-3,-3,3,3]);
	});

	it.each(['crear', 'editar', 'cancelar-web', 'cancelar-movil'] as const)('rechaza %s sin permiso de gestión', async (accion) => {
		const f = await fixture('COMPLETADA');
		const { productoId } = await f.documento();
		const anterior = auth.user;
		auth.user = { ...anterior!, role: 'regularUser', tenantRole: 'dependiente', permissions: new Set() };
		try {
			if (accion === 'crear') {
				expect(await createTransferenciaAction({ productos: [{ productoId, cantidad: 1 }], tipoOrigen: 'almacen', origenId,
					tipoDestino: 'almacen', destinoId, estado: 'PENDIENTE' })).toMatchObject({ success: false, error: { code: 'FORBIDDEN' } });
			} else if (accion === 'editar') {
				expect(await f.editar(7)).toMatchObject({ success: false, error: { code: 'FORBIDDEN' } });
			} else if (accion === 'cancelar-web') {
				expect(await deleteTransferenciaAction(f.transferenciaId)).toMatchObject({ success: false, error: { code: 'FORBIDDEN' } });
			} else {
				const response = await cancelarMobile(new Request('http://localhost/api/mobile/transfers/' + f.transferenciaId, { method: 'DELETE' }), {
					params: Promise.resolve({ id: f.transferenciaId }),
				});
				expect(response.status).toBe(403);
			}
			expect(await f.documento()).toMatchObject({ estado: 'COMPLETADA', cantidad: 5 });
			expect(await f.saldos()).toEqual([15, 15]);
			expect(await f.kardex()).toHaveLength(2);
			expect(await prisma.transferencia.count({ where: { tenantId, productoId } })).toBe(1);
		} finally { auth.user = anterior; }
	});

	it('rechaza editar un documento pendiente con almacén, PV o producto de otro tenant', async () => {
		const f = await fixture('EN_TRANSITO');
		const { productoId } = await f.documento();
		await prisma.transferencia.update({ where: { transferenciaId: f.transferenciaId }, data: { estado: 'PENDIENTE' } });
		const other = await prisma.tenant.create({ data: { nombre: randomUUID(), slug: randomUUID() } });
		const foreign = await prisma.almacen.create({ data: { tenantId: other.tenantId, nombre: 'Ajeno' } });
		const foreignPv = await prisma.puntoDeVenta.create({ data: { tenantId: other.tenantId, nombre: 'Ajeno' } });
		const cat = await prisma.categoria.create({ data: { tenantId: other.tenantId, nombre: 'Ajena' } });
		const product = await prisma.producto.create({ data: { tenantId: other.tenantId, categoriaId: cat.catId,
			almacenId: foreign.almacenId, nombre: 'Ajeno', precioCosto: 100, precioVenta: 150, stock: 0 } });
		try {
			expect(await updateTransferenciaAction({ transferenciaId: f.transferenciaId, productoId, cantidad: 10,
				tipoOrigen: 'almacen', origenId, tipoDestino: 'almacen', destinoId: foreign.almacenId }))
				.toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
			expect(await updateTransferenciaAction({ transferenciaId: f.transferenciaId, productoId, cantidad: 10,
				tipoOrigen: 'almacen', origenId, tipoDestino: 'punto_venta', destinoId: foreignPv.pvId }))
				.toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
			expect(await updateTransferenciaAction({ transferenciaId: f.transferenciaId, productoId: product.id, cantidad: 10,
				tipoOrigen: 'almacen', origenId, tipoDestino: 'almacen', destinoId }))
				.toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
			expect(await f.documento()).toMatchObject({ productoId, destinoId, estado: 'PENDIENTE' });
		} finally {
			await prisma.transferencia.update({ where: { transferenciaId: f.transferenciaId }, data: { destinoId, productoId, puntoDeVentaDestinoId: null } });
			await prisma.producto.delete({ where: { id: product.id } });
			await prisma.categoria.delete({ where: { catId: cat.catId } });
			await prisma.puntoDeVenta.delete({ where: { pvId: foreignPv.pvId } });
			await prisma.almacen.delete({ where: { almacenId: foreign.almacenId } });
			await prisma.tenant.delete({ where: { tenantId: other.tenantId } });
		}
	});

	it('rechaza convertir una transferencia en un traslado hacia su propio origen', async () => {
		const f = await fixture('COMPLETADA');
		const { productoId } = await f.documento();
		expect(await updateTransferenciaAction({ transferenciaId: f.transferenciaId, productoId, cantidad: 5,
			tipoOrigen: 'almacen', origenId, tipoDestino: 'almacen', destinoId: origenId }))
			.toMatchObject({ success: false, error: { code: 'VALIDATION_ERROR' } });
		expect(await f.documento()).toMatchObject({ destinoId, cantidad: 5 });
		expect(await f.saldos()).toEqual([15, 15]);
	});

	it('opera con permiso explícito sin exigir rol administrador', async () => {
		const f = await fixture('COMPLETADA');
		const anterior = auth.user;
		auth.user = { ...anterior!, role: 'regularUser', tenantRole: 'dependiente',
			permissions: new Set(['inventario.transferencias.gestionar']) };
		try {
			expect((await f.editar(6)).success).toBe(true);
			const response = await cancelarMobile(new Request('http://localhost/api/mobile/transfers/' + f.transferenciaId, { method: 'DELETE' }), {
				params: Promise.resolve({ id: f.transferenciaId }),
			});
			expect(response.status).toBe(200);
			expect(await f.saldos()).toEqual([20, 10]);
		} finally { auth.user = anterior; }
	});

	it.each([
		['almacen', 'almacen'], ['almacen', 'punto_venta'],
		['punto_venta', 'almacen'], ['punto_venta', 'punto_venta'],
	] as const)('matriz %s → %s: apertura, reservas, traslado y reversión', async (tipoOrigen, tipoDestino) => {
		const f = await fixture('EN_TRANSITO');
		const { productoId } = await f.documento();
		const origen = tipoOrigen === 'almacen' ? origenId : pvOrigen;
		const destino = tipoDestino === 'almacen' ? destinoId : pvDestino;
		for (const [tipo, ubicacionId, cantidad, reservada] of [
			[tipoOrigen, origen, 20, 5], [tipoDestino, destino, 10, 2],
		] as const) {
			const data = { cantidad, cantidadReservada: reservada, cantidadDisponible: cantidad - reservada };
			if (tipo === 'almacen') {
				await prisma.stockUbicacion.updateMany({ where: { tenantId, productoId, ubicacionId }, data });
				await prisma.stockUbicacionDetalle.updateMany({ where: { tenantId, productoId, almacenId: ubicacionId }, data });
			} else {
				await prisma.stockUbicacion.create({ data: { tenantId, productoId, tipoUbicacion: tipo, ubicacionId, ...data } });
			}
		}
		const result = await createTransferenciaAction({ productos: [{ productoId, cantidad: 4 }], tipoOrigen, origenId: origen,
			tipoDestino, destinoId: destino, estado: 'COMPLETADA' });
		expect(result.success).toBe(true);
		if (!result.success) throw new Error(result.error.message);
		const id = result.data!.transferencias[0].transferenciaId;
		const saldos = () => Promise.all([origen,destino].map(ubicacionId =>
			prisma.stockUbicacion.findFirstOrThrow({ where: { tenantId, productoId, ubicacionId } })));
		expect(await saldos()).toMatchObject([
			{ cantidad: 16, cantidadReservada: 5, cantidadDisponible: 11 },
			{ cantidad: 14, cantidadReservada: 2, cantidadDisponible: 12 },
		]);
		const movimientos = () => prisma.stockMoveLine.findMany({ where: { tenantId, tipoOrigen: 'TRANSFERENCIA', origenId: id } });
		expect((await movimientos()).map(m => m.cantidad).sort((a,b) => a-b)).toEqual([-4,4]);
		expect((await deleteTransferenciaAction(id)).success).toBe(true);
		expect(await saldos()).toMatchObject([
			{ cantidad: 20, cantidadReservada: 5, cantidadDisponible: 15 },
			{ cantidad: 10, cantidadReservada: 2, cantidadDisponible: 8 },
		]);
		expect((await movimientos()).map(m => m.cantidad).sort((a,b) => a-b)).toEqual([-4,-4,4,4]);
		// El mismo recorrido con recepción parcial y cancelación móvil.
		await prisma.transferencia.update({ where: { transferenciaId: f.transferenciaId }, data: {
			origenId: tipoOrigen === 'almacen' ? origen : null,
			puntoDeVentaOrigenId: tipoOrigen === 'punto_venta' ? origen : null,
			destinoId: tipoDestino === 'almacen' ? destino : null,
			puntoDeVentaDestinoId: tipoDestino === 'punto_venta' ? destino : null,
		} });
		expect((await completarTransferenciaAction({ transferenciaId: f.transferenciaId, cantidadRecibida: 4,
			claveRecepcion: randomUUID() })).success).toBe(true);
		expect(await f.documento()).toMatchObject({ estado: 'PARCIAL', cantidadRecibida: 4 });
		expect(await saldos()).toMatchObject([
			{ cantidad: 16, cantidadReservada: 5, cantidadDisponible: 11 },
			{ cantidad: 14, cantidadReservada: 2, cantidadDisponible: 12 },
		]);
		const cancel = await cancelarMobile(new Request('http://localhost/api/mobile/transfers/' + f.transferenciaId, {
			method: 'DELETE',
		}), { params: Promise.resolve({ id: f.transferenciaId }) });
		expect(cancel.status).toBe(200);
		expect(await saldos()).toMatchObject([
			{ cantidad: 20, cantidadReservada: 5, cantidadDisponible: 15 },
			{ cantidad: 10, cantidadReservada: 2, cantidadDisponible: 8 },
		]);
		expect((await f.kardex()).map(m => m.cantidad).sort((a,b) => a-b)).toEqual([-4,-4,4,4]);
	});

	it('no crea una transferencia pendiente desde PV si el disponible es menor que la proyección histórica', async () => {
		const f = await fixture('EN_TRANSITO');
		const { productoId } = await f.documento();
		await prisma.stockUbicacion.create({ data: { tenantId, productoId, tipoUbicacion: 'punto_venta',
			ubicacionId: pvOrigen, cantidad: 20, cantidadReservada: 18, cantidadDisponible: 2 } });
		await prisma.transferencia.create({ data: { tenantId, productoId, origenId,
			puntoDeVentaDestinoId: pvOrigen, cantidad: 20, estado: 'COMPLETADA' } });
		const before = await prisma.transferencia.count({ where: { tenantId, productoId } });
		expect(await createTransferenciaAction({ productos: [{ productoId, cantidad: 3 }], tipoOrigen: 'punto_venta', origenId: pvOrigen,
			tipoDestino: 'almacen', destinoId, estado: 'PENDIENTE' })).toMatchObject({
			success: false, error: { code: 'STOCK_INSUFICIENTE' },
		});
		expect(await prisma.transferencia.count({ where: { tenantId, productoId } })).toBe(before);
	});

	it.each(['almacen', 'punto_venta'] as const)('no admite una solicitud pendiente que exceda disponible al repetir SKU en %s', async tipoOrigen => {
		const f = await fixture('EN_TRANSITO');
		const { productoId } = await f.documento();
		const origen = tipoOrigen === 'almacen' ? origenId : pvOrigen;
		const data = { cantidad: 20, cantidadReservada: 15, cantidadDisponible: 5 };
		if (tipoOrigen === 'almacen') {
			await prisma.stockUbicacion.updateMany({ where: { tenantId, productoId, ubicacionId: origen }, data });
			await prisma.stockUbicacionDetalle.updateMany({ where: { tenantId, productoId, almacenId: origen }, data });
		} else {
			await prisma.stockUbicacion.create({ data: { tenantId, productoId, tipoUbicacion: tipoOrigen, ubicacionId: origen, ...data } });
		}
		const antes = await prisma.transferencia.count({ where: { tenantId, productoId } });
		const crear = (cantidades: number[], estado: 'COMPLETADA' | 'PENDIENTE') => createTransferenciaAction({
			productos: cantidades.map(cantidad => ({ productoId, cantidad })), tipoOrigen, origenId: origen,
			tipoDestino: 'almacen', destinoId, estado,
		});
		expect(await crear([3, 3], 'PENDIENTE')).toMatchObject({ success: false, error: { code: 'STOCK_INSUFICIENTE' } });
		expect(await prisma.transferencia.count({ where: { tenantId, productoId } })).toBe(antes);
		expect(await crear([3, 3], 'COMPLETADA')).toMatchObject({ success: false, error: { code: 'STOCK_INSUFICIENTE' } });
		expect(await prisma.transferencia.count({ where: { tenantId, productoId } })).toBe(antes);
		expect(await prisma.stockMoveLine.count({ where: { tenantId, productoId } })).toBe(0);
		expect(await prisma.stockUbicacion.findFirstOrThrow({ where: { tenantId, productoId, ubicacionId: origen } })).toMatchObject(data);

		// Dos líneas legítimas conservan documentos y movimientos separados.
		const result = await crear([2, 3], 'COMPLETADA');
		expect(result.success).toBe(true);
		if (!result.success) throw new Error(result.error.message);
		const ids = result.data!.transferencias.map(t => t.transferenciaId);
		expect(new Set(ids).size).toBe(2);
		const saldos = await prisma.stockUbicacion.findFirstOrThrow({ where: { tenantId, productoId, ubicacionId: origen } });
		expect(saldos).toMatchObject({ cantidad: 15, cantidadReservada: 15, cantidadDisponible: 0 });
		const movimientos = await prisma.stockMoveLine.findMany({ where: { tenantId, productoId, origenId: { in: ids } } });
		expect(movimientos.map(m => m.cantidad).sort((a,b) => a-b)).toEqual([-3,-2,2,3]);
	});

	it('no recibe un traslado histórico con destino PV de otra empresa', async () => {
		const f = await fixture('EN_TRANSITO');
		const { productoId } = await f.documento();
		const other = await prisma.tenant.create({ data: { nombre: randomUUID(), slug: randomUUID() } });
		const foreign = await prisma.puntoDeVenta.create({ data: { tenantId: other.tenantId, nombre: 'PV ajeno' } });
		try {
			await prisma.transferencia.update({ where: { transferenciaId: f.transferenciaId }, data: {
				destinoId: null, puntoDeVentaDestinoId: foreign.pvId,
			} });
			expect(await completarTransferenciaAction({ transferenciaId: f.transferenciaId, cantidadRecibida: 3,
				claveRecepcion: randomUUID() })).toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
			expect(await f.documento()).toMatchObject({ estado: 'EN_TRANSITO', cantidadRecibida: null });
			expect(await f.saldos()).toEqual([20, 10]);
			expect(await f.kardex()).toHaveLength(0);
			expect(await prisma.stockUbicacion.count({ where: { tenantId, productoId, ubicacionId: foreign.pvId } })).toBe(0);
		} finally {
			await prisma.transferencia.update({ where: { transferenciaId: f.transferenciaId }, data: {
				destinoId, puntoDeVentaDestinoId: null,
			} });
			await prisma.puntoDeVenta.delete({ where: { pvId: foreign.pvId } });
			await prisma.tenant.delete({ where: { tenantId: other.tenantId } });
		}
	});

	it.each(['editar', 'cancelar-web', 'cancelar-movil'] as const)('no permite %s un traslado completado con origen PV histórico ajeno', async accion => {
		const f = await fixture('COMPLETADA');
		const { productoId } = await f.documento();
		const other = await prisma.tenant.create({ data: { nombre: randomUUID(), slug: randomUUID() } });
		const foreign = await prisma.puntoDeVenta.create({ data: { tenantId: other.tenantId, nombre: 'PV ajeno' } });
		try {
			await prisma.transferencia.update({ where: { transferenciaId: f.transferenciaId }, data: {
				origenId: null, puntoDeVentaOrigenId: foreign.pvId,
			} });
			if (accion === 'editar') {
				expect(await f.editar(7)).toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
			} else if (accion === 'cancelar-web') {
				expect(await deleteTransferenciaAction(f.transferenciaId)).toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
			} else {
				const res = await cancelarMobile(new Request('http://localhost/api/mobile/transfers/' + f.transferenciaId, { method: 'DELETE' }), {
					params: Promise.resolve({ id: f.transferenciaId }),
				});
				expect(res.status).toBe(404);
			}
			expect(await f.documento()).toMatchObject({ estado: 'COMPLETADA', cantidad: 5, deletedAt: null });
			expect(await f.saldos()).toEqual([15,15]);
			expect(await f.kardex()).toHaveLength(2);
			expect(await prisma.stockUbicacion.count({ where: { tenantId, productoId, ubicacionId: foreign.pvId } })).toBe(0);
		} finally {
			await prisma.transferencia.update({ where: { transferenciaId: f.transferenciaId }, data: {
				origenId, puntoDeVentaOrigenId: null,
			} });
			await prisma.puntoDeVenta.delete({ where: { pvId: foreign.pvId } });
			await prisma.tenant.delete({ where: { tenantId: other.tenantId } });
		}
	});

	it('rechaza documentos históricos ambiguos que tienen almacén y PV en el mismo extremo', async () => {
		const f = await fixture('EN_TRANSITO');
		await prisma.transferencia.update({ where: { transferenciaId: f.transferenciaId }, data: {
			puntoDeVentaDestinoId: pvDestino,
		} });
		expect(await completarTransferenciaAction({ transferenciaId: f.transferenciaId, cantidadRecibida: 3,
			claveRecepcion: randomUUID() })).toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
		expect(await f.documento()).toMatchObject({ estado: 'EN_TRANSITO', cantidadRecibida: null });
		expect(await f.saldos()).toEqual([20,10]);
		expect(await f.kardex()).toHaveLength(0);
	});

	it.each([['web','lista'], ['web','detalle'], ['mobile-legacy','lista'], ['mobile-legacy','detalle'], ['mobile-v1','lista'], ['mobile-v1','detalle']] as const)('lector %s %s excluye documentos históricos con referencias ajenas', async (canal, modo) => {
		const f = await fixture('EN_TRANSITO');
		const { productoId } = await f.documento();
		const other = await prisma.tenant.create({ data: { nombre: randomUUID(), slug: randomUUID() } });
		const tag = randomUUID();
		const foreignPv = await prisma.puntoDeVenta.create({ data: { tenantId: other.tenantId, nombre: 'PV ' + tag } });
		const category = await prisma.categoria.create({ data: { tenantId: other.tenantId, nombre: tag } });
		const foreignWh = await prisma.almacen.create({ data: { tenantId: other.tenantId, nombre: 'Almacén ' + tag } });
		const foreignProduct = await prisma.producto.create({ data: { tenantId: other.tenantId, categoriaId: category.catId, almacenId: foreignWh.almacenId,
			nombre: 'Producto ' + tag, precioCosto: 70, precioVenta: 100, stock: 0 } });
		const base = { tenantId, productoId, origenId, destinoId, cantidad: 1, estado: 'EN_TRANSITO' };
		const malformed = await Promise.all([
			prisma.transferencia.create({ data: { ...base, destinoId: null, puntoDeVentaDestinoId: foreignPv.pvId } }),
			prisma.transferencia.create({ data: { ...base, productoId: foreignProduct.id } }),
			prisma.transferencia.create({ data: { ...base, puntoDeVentaDestinoId: pvDestino } }),
		]);
		const ids = malformed.map(t => t.transferenciaId);
		try {
			const total = await prisma.transferencia.count({ where: { tenantId, deletedAt: null } });
			// Los fixtures válidos son acumulativos; el total esperado no depende de la página.
			const valid = await prisma.transferencia.count({ where: { tenantId, deletedAt: null,
				producto: { tenantId },
				OR: [{ destinoId: { not: null }, puntoDeVentaDestinoId: null, destino: { tenantId } },
					{ destinoId: null, puntoDeVentaDestinoId: { not: null }, puntoDeVentaDestino: { tenantId } }],
			} });
			expect(valid).toBeLessThan(total);
			if (canal === 'web') {
				if (modo === 'lista') {
					const listado = await getTransferenciasAction({ page: 1, limit: 100 });
					expect(listado.success).toBe(true);
					if (!listado.success) throw new Error(listado.error.message);
					expect(listado.data!.transferencias.some(t => ids.includes(t.transferenciaId))).toBe(false);
					expect(listado.data!.pagination.total).toBe(valid);
					expect(JSON.stringify(listado)).not.toContain(tag);
					const first = await getTransferenciasAction({ page: 1, limit: 1 });
					expect(first.success).toBe(true);
					if (!first.success) throw new Error(first.error.message);
					expect(first.data!.pagination.total).toBe(valid);
					expect(first.data!.transferencias).toHaveLength(1);
					expect(ids).not.toContain(first.data!.transferencias[0].transferenciaId);
				} else {
					for (const id of ids) expect(await getTransferenciaByIdAction(id)).toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
					expect((await getTransferenciaByIdAction(f.transferenciaId)).success).toBe(true);
				}
			} else {
				const list = canal === 'mobile-v1' ? listaV1 : listaLegacy;
				const detail = canal === 'mobile-v1' ? detalleV1 : detalleLegacy;
				if (modo === 'lista') {
					const listado = await runWithTenantContext(tenantId, () => list(new Request('http://localhost/transfers?limit=100')));
					expect(listado.status).toBe(200);
					const body = await listado.json();
					expect(body.items.some((t: { transferenciaId: string }) => ids.includes(t.transferenciaId))).toBe(false);
					if (canal === 'mobile-v1') {
						expect(body.pagination.total).toBe(valid);
						const first = await runWithTenantContext(tenantId, () => list(new Request('http://localhost/transfers?limit=1')));
						const page = await first.json();
						expect(page.pagination.total).toBe(valid);
						expect(page.items).toHaveLength(1);
						expect(ids).not.toContain(page.items[0].transferenciaId);
					}
					expect(JSON.stringify(body)).not.toContain(tag);
				} else {
					for (const id of ids) {
						expect((await runWithTenantContext(tenantId, () => detail(new Request('http://localhost/transfers/' + id), {
							params: Promise.resolve({ id }),
						}))).status).toBe(404);
					}
					expect((await runWithTenantContext(tenantId, () => detail(new Request('http://localhost/transfers/' + f.transferenciaId), {
						params: Promise.resolve({ id: f.transferenciaId }),
					}))).status).toBe(200);
				}
			}
		} finally {
			await prisma.transferencia.deleteMany({ where: { transferenciaId: { in: ids }, tenantId } });
			await prisma.producto.delete({ where: { id: foreignProduct.id } });
			await prisma.categoria.delete({ where: { catId: category.catId } });
			await prisma.almacen.delete({ where: { almacenId: foreignWh.almacenId } });
			await prisma.puntoDeVenta.delete({ where: { pvId: foreignPv.pvId } });
			await prisma.tenant.delete({ where: { tenantId: other.tenantId } });
		}
	});
});
