import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
import { otorgarPuntosPorVenta } from '@/features/lealtad/services/lealtad-ledger-service';
import { revertirPuntosDeCompra } from '@/features/lealtad/services/reversion-ledger';

assertDisposableDatabase(process.env);
vi.mock('@/lib/server-actions/get-current-user', () => ({ getCurrentUser: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

let prisma: typeof import('@/lib/prisma').prisma;
let merge: typeof import('@/features/crm/actions').fusionarClientesAction;
const tenantId = crypto.randomUUID(), pvId = crypto.randomUUID(), programaId = crypto.randomUUID();
const principal = crypto.randomUUID(), secundario = crypto.randomUUID();
let verified = false;

beforeAll(async () => {
  prisma = (await import('@/lib/prisma')).prisma;
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
  assertDisposableDatabaseIdentity(identity, process.env);
  verified = true;
  merge = (await import('@/features/crm/actions')).fusionarClientesAction;
  const { getCurrentUser } = await import('@/lib/server-actions/get-current-user');
  vi.mocked(getCurrentUser).mockResolvedValue({
    userId: 'qa', tenantId, role: 'ADMIN', isActive: true, planFeatures: { 'crm-cdp': true },
    permissions: new Set(['operaciones.clientes.gestionar']),
  } as never);
  await prisma.tenant.create({ data: { tenantId, nombre: 'QA CRM ledger' } });
  await prisma.puntoDeVenta.create({ data: { pvId, tenantId, nombre: 'Caja test' } });
  await prisma.cliente.createMany({ data: [principal, secundario].map(clienteId => ({ tenantId, clienteId, nombre: 'QA cliente' })) });
  await prisma.programaLealtad.create({ data: { tenantId, programaId, nombre: 'QA puntos', puntosPorPeso: 1 } });
});

afterAll(async () => {
  try {
    if (!verified) return;
    await prisma.devolucionVenta.deleteMany({ where: { tenantId } });
    await prisma.historialPuntos.deleteMany({ where: { tenantId } });
    await prisma.clienteLealtad.deleteMany({ where: { tenantId } });
    await prisma.venta.deleteMany({ where: { tenantId } });
    await prisma.clienteDuplicado.deleteMany({ where: { tenantId } });
    await prisma.programaLealtad.deleteMany({ where: { tenantId } });
    await prisma.puntoDeVenta.deleteMany({ where: { tenantId } });
    await prisma.auditLog.deleteMany({
      where: { entidad: 'CLIENTE', detalles: { path: ['tenantId'], equals: tenantId } },
    });
    await prisma.cliente.deleteMany({ where: { tenantId } });
    await prisma.tenant.delete({ where: { tenantId } });
  } finally { await prisma?.$disconnect(); }
});

it('conserva identidad, ledger y devolución válida si el secundario tiene puntos', async () => {
  const { ventaId } = await prisma.venta.create({ data: { tenantId, clienteId: secundario, puntoDeVentaId: pvId, cantidad: 1, total: 700 } });
  await prisma.$transaction(tx => otorgarPuntosPorVenta(tx, { tenantId, clienteId: secundario, ventaId }));
  const result = await merge({ clientePrincipal: principal, clienteSecundario: secundario });
  const refund = prisma.$transaction(async tx => {
    const d = await tx.devolucionVenta.create({ data: { tenantId, ventaId, subtotal: 700, descuento: 0, total: 700, createdById: 'qa' } });
    return revertirPuntosDeCompra(tx, { tenantId, ventaId, origen: 'DEVOLUCION', devolucionId: d.devolucionId });
  });
  if (result.success) {
    await expect(refund).rejects.toMatchObject({ code: 'LEDGER_CONFLICTO' });
  } else {
    expect(await refund).toBe(7);
  }
  expect(result.success).toBe(false);
  if (!result.success) expect(result.error.code).toBe('CRM_HISTORY_MERGE_BLOCKED');
  expect(await prisma.cliente.count({ where: { tenantId } })).toBe(2);
  expect(await prisma.venta.findUniqueOrThrow({ where: { ventaId } })).toMatchObject({ clienteId: secundario });
  expect(await prisma.clienteLealtad.findUniqueOrThrow({ where: { clienteId: secundario } })).toMatchObject({ saldoPuntos: 0 });
  expect(await prisma.clienteDuplicado.count({ where: { tenantId } })).toBe(0);
});

it('permite fusionar un secundario sin historial aunque el principal tenga puntos', async () => {
  const destino = (await prisma.cliente.create({ data: { tenantId, nombre: 'Titular' } })).clienteId;
  const limpio = (await prisma.cliente.create({ data: { tenantId, nombre: 'Duplicado vacío' } })).clienteId;
  const { ventaId } = await prisma.venta.create({ data: { tenantId, clienteId: destino, puntoDeVentaId: pvId, cantidad: 1, total: 700 } });
  await prisma.$transaction(tx => otorgarPuntosPorVenta(tx, { tenantId, clienteId: destino, ventaId }));
  const result = await merge({ clientePrincipal: destino, clienteSecundario: limpio });
  expect(result.success).toBe(true);
  expect(await prisma.cliente.findUnique({ where: { clienteId: limpio } })).toBeNull();
  expect(await prisma.clienteLealtad.findUniqueOrThrow({ where: { clienteId: destino } })).toMatchObject({ saldoPuntos: 7 });
});

it('espera una venta concurrente y protege la venta recién confirmada sin puntos', async () => {
  const destino = (await prisma.cliente.create({ data: { tenantId, nombre: 'Titular concurrente' } })).clienteId;
  const origen = (await prisma.cliente.create({ data: { tenantId, nombre: 'Comprador concurrente' } })).clienteId;
  let ready!: () => void, release!: () => void;
  const inserted = new Promise<void>(resolve => { ready = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const selling = prisma.$transaction(async tx => {
    const sale = await tx.venta.create({ data: { tenantId, clienteId: origen, puntoDeVentaId: pvId, cantidad: 1, total: 700 } });
    ready();
    await gate;
    return sale.ventaId;
  });
  await inserted;
  const merging = merge({ clientePrincipal: destino, clienteSecundario: origen });
  await new Promise(resolve => setTimeout(resolve, 150));
  release();
  const [ventaId, result] = await Promise.all([selling, merging]);
  expect(await prisma.venta.findUnique({ where: { ventaId } })).toMatchObject({ clienteId: origen });
  expect(result.success).toBe(false);
  if (!result.success) expect(result.error.code).toBe('CRM_HISTORY_MERGE_BLOCKED');
});

it.each(['venta de servicios', 'nota de cobro'] as const)('protege %s de un borrado en cascada', async tipo => {
  const destino = await prisma.cliente.create({ data: { tenantId, nombre: 'Titular de prueba' } });
  const origen = await prisma.cliente.create({ data: { tenantId, nombre: 'Secundario con historial' } });
  const clienteId = origen.clienteId;
  const servicio = tipo === 'venta de servicios' ? await prisma.servicios.create({
    data: { tenantId, nombre: 'Servicio de prueba', precio: 700, descripcion: 'Fixture de fusión' },
  }) : null;
  try {
    if (servicio) {
      await prisma.ventaServicios.create({
        data: { tenantId, clienteId, servicioId: servicio.servicioId, cantidad: 1, total: 700 },
      });
    } else {
      await prisma.cobroNota.create({ data: { tenantId, clienteId, texto: 'Contacto de prueba', createdById: 'qa' } });
    }

    const result = await merge({ clientePrincipal: destino.clienteId, clienteSecundario: clienteId });
    const where = { tenantId, clienteId };
    const registros = servicio ? await prisma.ventaServicios.count({ where }) : await prisma.cobroNota.count({ where });
    expect({ result, registros, origen: await prisma.cliente.count({ where }) }).toMatchObject({
      result: { success: false, error: { code: 'CRM_HISTORY_MERGE_BLOCKED' } }, registros: 1, origen: 1,
    });
  } finally {
    await prisma.cobroNota.deleteMany({ where: { tenantId, clienteId } });
    if (servicio) {
      await prisma.ventaServicios.deleteMany({ where: { tenantId, servicioId: servicio.servicioId } });
      await prisma.servicios.deleteMany({ where: { tenantId, servicioId: servicio.servicioId } });
    }
  }
});


it.each([
  ['revocación explícita', { consentimientos: { marketing: false } }],
  ['preferencias de comunicación', { preferenciasComunicacion: { email: false } }],
  ['segmento manual', { segmento: 'VIP' }],
  ['límite de crédito cero', { limiteCredito: 0 }],
] as const)('conserva %s aunque no haya compras en el perfil secundario', async (_caso, datos) => {
  const destino = await prisma.cliente.create({ data: { tenantId, nombre: 'Titular', consentimientos: { marketing: true } } });
  const origen = await prisma.cliente.create({ data: { tenantId, nombre: 'Secundario', ...datos } });
  const result = await merge({ clientePrincipal: destino.clienteId, clienteSecundario: origen.clienteId });
  expect({
    result,
    origen: await prisma.cliente.findUnique({ where: { clienteId: origen.clienteId } }),
    destino: await prisma.cliente.findUnique({ where: { clienteId: destino.clienteId }, select: { consentimientos: true } }),
  }).toMatchObject({
    result: { success: false, error: { code: 'CRM_HISTORY_MERGE_BLOCKED' } },
    origen: datos, destino: { consentimientos: { marketing: true } },
  });
});

it('conserva al cliente si el consentimiento vigente es nulo pero existe revocación auditada', async () => {
  const destino = await prisma.cliente.create({ data: { tenantId, nombre: 'Titular', consentimientos: { marketing: true } } });
  const origen = await prisma.cliente.create({ data: { tenantId, nombre: 'Secundario', consentimientos: { marketing: true } } });
  const { actualizarPerfilCdpAction } = await import('@/features/crm/actions');
  expect(await actualizarPerfilCdpAction({ clienteId: origen.clienteId, consentimientos: null }))
    .toMatchObject({ success: true });
  expect(await prisma.cliente.findUnique({ where: { clienteId: origen.clienteId } })).toMatchObject({ consentimientos: null });
  expect(await prisma.auditLog.count({ where: { entidad: 'CLIENTE', entidadId: origen.clienteId } })).toBe(1);
  expect(await merge({ clientePrincipal: destino.clienteId, clienteSecundario: origen.clienteId }))
    .toMatchObject({ success: false, error: { code: 'CRM_HISTORY_MERGE_BLOCKED' } });
});
