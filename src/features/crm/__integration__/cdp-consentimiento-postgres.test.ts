import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { prisma } from '@/lib/prisma';
import { AuditLogService } from '@/lib/services/audit-log-service';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';
vi.mock('@/lib/server-actions/get-current-user');
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { actualizarPerfilCdpAction } from '../actions';

assertDisposableDatabase(process.env);
const tenantId = crypto.randomUUID(), clienteId = crypto.randomUUID();
let verified = false;
describe('consentimiento CDP durable', () => {
  beforeAll(async () => {
    const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
      SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"`;
    assertDisposableDatabaseIdentity(identity, process.env);
    verified = true;
    await prisma.tenant.create({ data: { tenantId, nombre: 'CDP audit test' } });
    await prisma.cliente.create({ data: { tenantId, clienteId, nombre: 'Cliente test', consentimientos: { marketing: false } } });
    vi.mocked(getCurrentUser).mockResolvedValue({ userId: 'qa', tenantId, role: 'regularUser', tenantRole: 'manager', isActive: true,
      planFeatures: { 'crm-cdp': true }, permissions: new Set(['operaciones.clientes.gestionar']) } as never);
  });
  afterAll(async () => {
    try {
      if (verified) {
        await prisma.auditLog.deleteMany({ where: { entidad: 'CLIENTE', entidadId: clienteId } });
        await prisma.cliente.deleteMany({ where: { tenantId, clienteId } });
        await prisma.tenant.deleteMany({ where: { tenantId } });
      }
    } finally { await prisma.$disconnect(); }
  });
  it('dos cambios iguales concurrentes producen una sola concesión auditada', async () => {
    const input = { clienteId, consentimientos: { marketing: true } };
    const resultados = await Promise.all([actualizarPerfilCdpAction(input), actualizarPerfilCdpAction(input)]);
    expect(resultados.map(r => r.success)).toEqual([true, true]);
    const log = await prisma.auditLog.findMany({ where: { entidad: 'CLIENTE', entidadId: clienteId } });
    expect(log).toEqual([expect.objectContaining({ usuarioId: 'qa', detalles: { tipo: 'CDP_CONSENTIMIENTO', tenantId,
      cambios: [{ clave: 'marketing', antes: false, despues: true }] } })]);
  });
  it('fallo de auditoría revierte perfil; null revoca al reintentar', async () => {
    const audit = vi.spyOn(AuditLogService, 'logStrict').mockRejectedValueOnce(new Error('CDP audit test failure'));
    try { expect(await actualizarPerfilCdpAction({ clienteId, consentimientos: null })).toMatchObject({ success: false }); }
    finally { audit.mockRestore(); }
    expect(await prisma.cliente.findUniqueOrThrow({ where: { tenantId, clienteId } })).toMatchObject({ consentimientos: { marketing: true } });
    expect(await actualizarPerfilCdpAction({ clienteId, consentimientos: null })).toMatchObject({ success: true });
    expect(await prisma.cliente.findUniqueOrThrow({ where: { tenantId, clienteId } })).toMatchObject({ consentimientos: null });
    expect(await prisma.auditLog.count({ where: { entidad: 'CLIENTE', entidadId: clienteId } })).toBe(2);
  });
});
