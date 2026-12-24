import { afterAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { prisma } from '@/lib/prisma';
import { getDocumentoFiscalAction, reintentarFiscalAction } from '@/features/facturas/actions-fiscal';

const ctx = vi.hoisted(() => ({ user: null as AuthenticatedUser | null,
  afterRead: undefined as undefined | (() => Promise<void>),
}));
vi.mock('@/lib/server-actions/get-current-user', () => ({ getCurrentUser: vi.fn(async () => ctx.user) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
// Barrera después de la lectura real de PostgreSQL; ninguna otra operación se simula.
vi.mock('@/lib/prisma', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/prisma')>();
  const db = new Proxy(real.prisma, {
    get(target, property, receiver) {
      if (property !== 'factura') return Reflect.get(target, property, receiver);
      const delegate = target.factura;
      return new Proxy(delegate, {
        get(model, key, modelReceiver) {
          if (key !== 'findFirst') return Reflect.get(model, key, modelReceiver);
          return async (args: Parameters<typeof delegate.findFirst>[0]) => {
            const result = await delegate.findFirst(args);
            if (args?.select?.fiscalDocument) await ctx.afterRead?.();
            return result;
          };
        },
      });
    },
  });
  return { ...real, prisma: db };
});

const tenants: string[] = [];
async function fixture() {
  const tenant = await prisma.tenant.create({ data: { nombre: 'Fiscal R26', slug: randomUUID(),
    fiscalActivado: true, taxId: 'QA', razonSocial: 'QA' } });
  tenants.push(tenant.tenantId);
  ctx.user = { userId: 'qa-fiscal', tenantId: tenant.tenantId, role: 'user', tenantRole: 'manager',
    isActive: true, planFeatures: { 'facturacion-fiscal': true },
    permissions: new Set(['ventas.facturas.consultar']),
  } as AuthenticatedUser;
  const serie = await prisma.serieFacturacion.create({ data: { tenantId: tenant.tenantId,
    prefijo: 'R26', descripcion: 'QA' } });
  const cliente = await prisma.cliente.create({ data: { tenantId: tenant.tenantId, nombre: 'Cliente QA' } });
  async function document(estado: 'RECHAZADA' | 'PENDIENTE', older = false) {
    const factura = await prisma.factura.create({ data: { tenantId: tenant.tenantId, serieId: serie.serieId,
      clienteId: cliente.clienteId, numeroFactura: randomUUID(), subtotal: 100, total: 100, creadoPor: 'qa' } });
    await prisma.fiscalDocument.create({ data: { tenantId: tenant.tenantId, facturaId: factura.idFactura,
      estado, createdAt: new Date(older ? '2026-01-01' : '2026-02-01') } });
    return factura.idFactura;
  }
  return { tenantId: tenant.tenantId, document };
}
afterAll(async () => {
  ctx.afterRead = undefined;
  for (const tenantId of tenants) {
    await prisma.fiscalDocument.deleteMany({ where: { tenantId } });
    await prisma.factura.deleteMany({ where: { tenantId } });
    await prisma.serieFacturacion.deleteMany({ where: { tenantId } });
    await prisma.cliente.deleteMany({ where: { tenantId } });
    await prisma.tenant.delete({ where: { tenantId } });
  }
});
describe('R26 documentos fiscales LOCAL PostgreSQL', () => {
  it('R26 #148 retry desactualizado no timbra otra vez', async () => {
    const f = await fixture();
    const id = await f.document('RECHAZADA');
    let reached!: () => void;
    let release!: () => void;
    const gated = new Promise<void>(resolve => { reached = resolve; });
    const wait = new Promise<void>(resolve => { release = resolve; });
    let reads = 0;
    ctx.afterRead = async () => { if (++reads === 1) { reached(); await wait; } };
    const stale = reintentarFiscalAction(id);
    try {
      await gated;
      expect(await reintentarFiscalAction(id)).toMatchObject({ success: true, data: { estado: 'TIMBRADA' } });
    } finally { release(); }
    await stale;
    ctx.afterRead = undefined;
    const doc = await prisma.fiscalDocument.findUniqueOrThrow({ where: { facturaId: id } });
    expect(doc.estado).toBe('TIMBRADA');
    expect(await prisma.fiscalEmisionEvent.count({ where: { fiscalDocumentId: doc.fiscalDocumentId, estado: 'TIMBRADO' } })).toBe(1);
  });
  it('R26 #149 respuesta pertenece al documento pedido aunque otro sea más antiguo', async () => {
    const f = await fixture();
    const older = await f.document('PENDIENTE', true);
    const id = await f.document('RECHAZADA');
    const result = await reintentarFiscalAction(id);
    const requested = await prisma.fiscalDocument.findUniqueOrThrow({ where: { facturaId: id } });
    expect(result).toMatchObject({ success: true, data: { estado: requested.estado } });
    expect(await prisma.fiscalDocument.findUniqueOrThrow({ where: { facturaId: older } })).toMatchObject({ estado: 'TIMBRADA' });
  });
  it('R26 #150 bloquea lectura/retry sin permiso incluso con feature fiscal', async () => {
    const f = await fixture();
    const id = await f.document('RECHAZADA');
    ctx.user = { ...ctx.user!, permissions: new Set() };
    expect(await getDocumentoFiscalAction(id)).toMatchObject({ success: false, error: { code: 'FORBIDDEN' } });
    expect(await reintentarFiscalAction(id)).toMatchObject({ success: false, error: { code: 'FORBIDDEN' } });
    expect(await prisma.fiscalDocument.findUniqueOrThrow({ where: { facturaId: id } })).toMatchObject({ estado: 'RECHAZADA' });
  });
});
