import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';

assertDisposableDatabase(process.env);
vi.mock('@/lib/server-actions/get-current-user', () => ({ getCurrentUser: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
let prisma: typeof import('@/lib/prisma').prisma;
let canje: typeof import('../actions').canjePuntosAction;
const tenantId = crypto.randomUUID(), clienteId = crypto.randomUUID(), otroClienteId = crypto.randomUUID(), programaId = crypto.randomUUID();
let verified = false;
beforeAll(async () => {
  prisma = (await import('@/lib/prisma')).prisma;
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
  assertDisposableDatabaseIdentity(identity, process.env);
  verified = true;
  canje = (await import('../actions')).canjePuntosAction;
  const { getCurrentUser } = await import('@/lib/server-actions/get-current-user');
  vi.mocked(getCurrentUser).mockResolvedValue({ userId: 'qa', tenantId, role: 'ADMIN', planFeatures: { 'lealtad-programa': true }, permissions: new Set(['operaciones.lealtad.canjear']) } as never);
  await prisma.tenant.create({ data: { tenantId, nombre: 'QA canje' } });
  await prisma.programaLealtad.create({ data: { tenantId, programaId, nombre: 'QA puntos', puntosMinimos: 3, valorCanje: 100 } });
  for (const id of [clienteId, otroClienteId]) {
    await prisma.cliente.create({ data: { tenantId, clienteId: id, nombre: 'QA cliente' } });
    await prisma.clienteLealtad.create({ data: { tenantId, clienteId: id, programaId, saldoPuntos: 10 } });
  }
});
afterAll(async () => {
  try {
    if (!verified) return;
    await prisma.historialPuntos.deleteMany({ where: { tenantId } });
    await prisma.clienteLealtad.deleteMany({ where: { tenantId } });
    await prisma.programaLealtad.deleteMany({ where: { tenantId } });
    await prisma.cliente.deleteMany({ where: { tenantId } });
    await prisma.tenant.delete({ where: { tenantId } });
  } finally { await prisma?.$disconnect(); }
});
it('rechaza un canje sin referencia antes de descontar saldo incluso al reenviar', async () => {
  const input = { clienteId, puntos: 3 } as Parameters<typeof canje>[0];
  for (let i = 0; i < 2; i++) expect(await canje(input)).toMatchObject({ success: false, error: { code: 'VALIDATION_ERROR' } });
  expect(await prisma.clienteLealtad.findUniqueOrThrow({ where: { clienteId } })).toMatchObject({ saldoPuntos: 10 });
  expect(await prisma.historialPuntos.count({ where: { tenantId } })).toBe(0);
});
it('replay concurrente y tras editar el programa recupera el mismo resultado sin descontar otra vez', async () => {
  const input = { clienteId: otroClienteId, puntos: 3, referenciaId: 'r11-replay' };
  const [a,b] = await Promise.all([canje(input), canje(input)]);
  expect(a).toMatchObject({ success: true, data: { aprobado: true, valorCanje: 100, nuevoSaldo: 7 } });
  expect(b).toEqual(a);
  await prisma.programaLealtad.update({ where: { programaId }, data: { valorCanje: 200 } });
  expect(await canje(input)).toEqual(a);
  expect(await canje({ ...input, puntos: 6 })).toMatchObject({ success: false, error: { code: 'LEDGER_CONFLICTO' } });
  expect(await canje({ ...input, clienteId })).toMatchObject({ success: false, error: { code: 'LEDGER_CONFLICTO' } });
  expect(await prisma.clienteLealtad.findUniqueOrThrow({ where: { clienteId: otroClienteId } })).toMatchObject({ saldoPuntos: 7, puntosCanjeados: 3 });
  expect(await prisma.historialPuntos.count({ where: { tenantId, clienteId: otroClienteId, tipo: 'CANJE' } })).toBe(1);
});
it('un canje histórico no se recalcula, y la misma referencia de otro tenant es independiente', async () => {
  await prisma.historialPuntos.create({ data: { tenantId, clienteId, programaId, tipo: 'CANJE',
    puntos: -3, saldoAcumulado: 7, referenciaId: 'historico', idempotenciaKey: 'CANJE-historico' } });
  await prisma.clienteLealtad.update({ where: { clienteId }, data: { saldoPuntos: 7, puntosCanjeados: 3 } });
  expect(await canje({ clienteId, puntos: 3, referenciaId: 'historico' })).toMatchObject({ success: false, error: { code: 'DUPLICATE' } });
  expect(await prisma.clienteLealtad.findUniqueOrThrow({ where: { clienteId } })).toMatchObject({ saldoPuntos: 7, puntosCanjeados: 3 });
  const tenantOtro = crypto.randomUUID(), clienteOtro = crypto.randomUUID(), programaOtro = crypto.randomUUID();
  const { getCurrentUser } = await import('@/lib/server-actions/get-current-user');
  await prisma.tenant.create({ data: { tenantId: tenantOtro, nombre: 'QA otro canje' } });
  try {
    await prisma.programaLealtad.create({ data: { tenantId: tenantOtro, programaId: programaOtro, nombre: 'QA puntos', puntosMinimos: 3, valorCanje: 100 } });
    await prisma.cliente.create({ data: { tenantId: tenantOtro, clienteId: clienteOtro, nombre: 'QA otro' } });
    await prisma.clienteLealtad.create({ data: { tenantId: tenantOtro, clienteId: clienteOtro, programaId: programaOtro, saldoPuntos: 10 } });
    vi.mocked(getCurrentUser).mockResolvedValue({ userId: 'qa', tenantId: tenantOtro, role: 'ADMIN', planFeatures: { 'lealtad-programa': true }, permissions: new Set(['operaciones.lealtad.canjear']) } as never);
    expect(await canje({ clienteId: clienteOtro, puntos: 3, referenciaId: 'historico' })).toMatchObject({ success: true, data: { nuevoSaldo: 7 } });
    expect(await canje({ clienteId, puntos: 3, referenciaId: 'historico' })).toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
  } finally {
    await prisma.historialPuntos.deleteMany({ where: { tenantId: tenantOtro } });
    await prisma.clienteLealtad.deleteMany({ where: { tenantId: tenantOtro } });
    await prisma.programaLealtad.deleteMany({ where: { tenantId: tenantOtro } });
    await prisma.cliente.deleteMany({ where: { tenantId: tenantOtro } });
    await prisma.tenant.delete({ where: { tenantId: tenantOtro } });
  }
});
