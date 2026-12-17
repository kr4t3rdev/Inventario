import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertDisposableDatabase, assertDisposableDatabaseIdentity } from '../../../../scripts/ci/disposable-database.mjs';

assertDisposableDatabase(process.env);
vi.mock('@/lib/server-actions/get-current-user', () => ({ getCurrentUser: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

let prisma: typeof import('@/lib/prisma').prisma;
let persist: typeof import('@/features/contabilidad/services/initial-receivables-persistence').persistInitialReceivables;
let merge: typeof import('@/features/crm/actions').fusionarClientesAction;
let tenantId = '';
let principal = '';
let secundario = '';
let initId = '';
let createdCurrency = false;

describe('fusión y CxC inicial concurrentes en PostgreSQL', { timeout: 30_000 }, () => {
  beforeAll(async () => {
    prisma = (await import('@/lib/prisma')).prisma;
    persist = (await import('@/features/contabilidad/services/initial-receivables-persistence')).persistInitialReceivables;
    merge = (await import('@/features/crm/actions')).fusionarClientesAction;
    const getCurrentUser = (await import('@/lib/server-actions/get-current-user')).getCurrentUser;
    const identity = await prisma.$queryRaw<Array<{ databaseName: string; roleName: string; serverPort: number }>>`
      SELECT current_database() AS "databaseName", current_user AS "roleName", inet_server_port() AS "serverPort"
    `;
    assertDisposableDatabaseIdentity(identity[0], process.env);
    if (!(await prisma.moneda.findUnique({ where: { codigo: 'CUP' } }))) {
      await prisma.moneda.create({ data: { codigo: 'CUP', nombre: 'Peso cubano', simbolo: 'CUP' } });
      createdCurrency = true;
    }
    tenantId = (await prisma.tenant.create({ data: { nombre: 'QA CRM', slug: randomUUID() } })).tenantId;
    principal = (await prisma.cliente.create({ data: { tenantId, nombre: 'Principal' } })).clienteId;
    secundario = (await prisma.cliente.create({ data: { tenantId, nombre: 'Secundario' } })).clienteId;
    await prisma.tenantAccountingPolicy.create({ data: { tenantId, functionalCurrencyCode: 'CUP', updatedBy: 'qa' } });
    initId = (await prisma.inicializacionContable.create({ data: {
      tenantId, idempotencyKey: 'qa-crm', payloadHash: 'a'.repeat(64),
    } })).inicializacionId;
    vi.mocked(getCurrentUser).mockResolvedValue({
      userId: 'qa', tenantId, name: 'QA', email: 'qa@test.invalid', role: 'ADMIN',
      isActive: true, planFeatures: { 'crm-cdp': true },
      permissions: new Set(['operaciones.clientes.gestionar']),
    } as never);
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.cuentaPorCobrar.deleteMany({ where: { tenantId } });
    await prisma.inicializacionContable.deleteMany({ where: { tenantId } });
    await prisma.tenantAccountingPolicy.deleteMany({ where: { tenantId } });
    await prisma.cliente.deleteMany({ where: { tenantId } });
    if (tenantId) await prisma.tenant.delete({ where: { tenantId } });
    if (createdCurrency) await prisma.moneda.delete({ where: { codigo: 'CUP' } });
    await prisma.$disconnect();
  });

  it('rechaza la autofusión sin eliminar clientes ni registrar una fusión', async () => {
    const result = await merge({ clientePrincipal: principal, clienteSecundario: principal });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.code).toBe('VALIDATION_ERROR');
    expect(await prisma.cliente.count({ where: { tenantId } })).toBe(2);
    expect(await prisma.cliente.findFirst({ where: { tenantId, clienteId: principal } })).not.toBeNull();
    expect(await prisma.clienteDuplicado.count({ where: { tenantId } })).toBe(0);
  });

  it('traslada una oferta y deuda ordinaria al principal sin cambiar su importe', async () => {
    const origen = await prisma.cliente.create({ data: { tenantId, nombre: 'Duplicado comercial' } });
    const clienteId = origen.clienteId;
    const oferta = await prisma.oferta.create({
      data: { tenantId, clienteId, numeroOferta: randomUUID(), subtotal: 30, total: 30 },
    });
    const cuenta = await prisma.cuentaPorCobrar.create({ data: { tenantId, clienteId, montoDeuda: 30 } });
    try {
      expect(await merge({ clientePrincipal: principal, clienteSecundario: clienteId })).toMatchObject({ success: true });
      expect(await prisma.cliente.findUnique({ where: { clienteId } })).toBeNull();
      const nuevaOferta = await prisma.oferta.findUniqueOrThrow({ where: { id: oferta.id } });
      const nuevaCuenta = await prisma.cuentaPorCobrar.findUniqueOrThrow({ where: { id: cuenta.id } });
      expect([nuevaOferta.clienteId, nuevaCuenta.clienteId]).toEqual([principal, principal]);
      expect([nuevaOferta.total.toNumber(), nuevaCuenta.montoDeuda.toNumber()]).toEqual([30, 30]);
      expect(await prisma.clienteDuplicado.findFirst({ where: { tenantId, clientePrincipal: principal } }))
        .toMatchObject({ clientesFusionados: [principal, clienteId] });
    } finally {
      await prisma.oferta.deleteMany({ where: { tenantId, id: oferta.id } });
      await prisma.cuentaPorCobrar.deleteMany({ where: { tenantId, id: cuenta.id } });
      await prisma.clienteDuplicado.deleteMany({ where: { tenantId, clientesFusionados: { has: clienteId } } });
      await prisma.cliente.deleteMany({ where: { tenantId, clienteId } });
    }
  });

  it('espera a la carga y rechaza la fusión al ver la deuda ya confirmada', async () => {
    let release!: () => void;
    let ready!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const locked = new Promise<void>((resolve) => { ready = resolve; });
    const loading = prisma.$transaction(async (tx) => {
      await persist(tx, { tenantId, inicializacionId: initId, cuentas: [{
        referenciaFila: 'fila-1', clienteId: secundario, moneda: 'CUP', saldo: '20',
      }] });
      ready();
      await gate;
    });
    await locked;
    const merging = merge({ clientePrincipal: principal, clienteSecundario: secundario });
    try {
      const premature = await Promise.race([
        merging.then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 150)),
      ]);
      expect(premature).toBe(false);
    } finally {
      release();
      await loading;
    }
    const result = await merging;
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.code).toBe('INITIAL_RECEIVABLE_MERGE_BLOCKED');
    expect(await prisma.cliente.count({ where: { tenantId } })).toBe(2);
    const debt = await prisma.cuentaPorCobrar.findFirstOrThrow({ where: { tenantId } });
    expect(debt.clienteId).toBe(secundario);
  });
});
