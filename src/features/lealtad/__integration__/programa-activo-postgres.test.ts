import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';

assertDisposableDatabase(process.env);
vi.mock('@/lib/server-actions/get-current-user', () => ({ getCurrentUser: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
let prisma: typeof import('@/lib/prisma').prisma;
let actualizar: typeof import('../actions-admin').updateProgramaLealtadAction;
const tenantId = crypto.randomUUID(), otroTenantId = crypto.randomUUID();
let verified = false;
beforeAll(async () => {
  prisma = (await import('@/lib/prisma')).prisma;
  const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
    SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
  assertDisposableDatabaseIdentity(identity, process.env);
  verified = true;
  actualizar = (await import('../actions-admin')).updateProgramaLealtadAction;
  const { getCurrentUser } = await import('@/lib/server-actions/get-current-user');
  vi.mocked(getCurrentUser).mockResolvedValue({ userId: 'qa', tenantId, role: 'ADMIN', planFeatures: { 'lealtad-programa': true } } as never);
  await prisma.tenant.createMany({ data: [{ tenantId, nombre: 'QA programa' }, { tenantId: otroTenantId, nombre: 'QA otro' }] });
});
afterAll(async () => {
  try {
    if (!verified) return;
    await prisma.programaLealtad.deleteMany({ where: { tenantId: { in: [tenantId, otroTenantId] } } });
    await prisma.tenant.deleteMany({ where: { tenantId: { in: [tenantId, otroTenantId] } } });
  } finally { await prisma?.$disconnect(); }
});
it('dos lecturas antes de insertar no producen dos programas activos del mismo tenant', async () => {
  let participantes = 0;
  let liberar!: () => void;
  const barrera = new Promise<void>(resolve => { liberar = resolve; });
  const resultados = await Promise.allSettled(['A', 'B'].map(nombre => prisma.$transaction(async tx => {
    expect(await tx.programaLealtad.findFirst({ where: { tenantId, activo: true } })).toBeNull();
    if (++participantes === 2) liberar();
    await barrera;
    return tx.programaLealtad.create({ data: { tenantId, nombre, activo: true } });
  }, { timeout: 15000 })));
  expect(resultados.filter(r => r.status === 'fulfilled')).toHaveLength(1);
  expect(await prisma.programaLealtad.count({ where: { tenantId, activo: true } })).toBe(1);
  await expect(prisma.programaLealtad.create({ data: { tenantId: otroTenantId, nombre: 'Independiente', activo: true } })).resolves.toMatchObject({ activo: true });
});
it('impide reactivar un programa mientras otro está activo; permite luego del cierre', async () => {
  const actual = await prisma.programaLealtad.findFirstOrThrow({ where: { tenantId, activo: true } });
  const inactivo = await prisma.programaLealtad.create({ data: { tenantId, nombre: 'Inactivo', activo: false } });
  expect(await actualizar({ programaId: inactivo.programaId, activo: true })).toMatchObject({ success: false });
  expect(await prisma.programaLealtad.count({ where: { tenantId, activo: true } })).toBe(1);
  expect(await actualizar({ programaId: actual.programaId, activo: false })).toMatchObject({ success: true });
  expect(await actualizar({ programaId: inactivo.programaId, activo: true })).toMatchObject({ success: true });
  expect(await prisma.programaLealtad.count({ where: { tenantId, activo: true } })).toBe(1);
});
