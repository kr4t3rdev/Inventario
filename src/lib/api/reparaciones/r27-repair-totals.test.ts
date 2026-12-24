import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { state, tx, db } = vi.hoisted(() => {
  const state = { row: {} as Record<string, unknown>, items: [] as Array<Record<string, unknown>>, materials: [] as Array<Record<string, unknown>> };
  const tx = {
    ordenReparacion: {
      update: vi.fn(async ({ data }) => { Object.assign(state.row, data); return { ...state.row }; }),
      findUnique: vi.fn(async () => ({ ...state.row })),
      findFirst: vi.fn(async () => ({ ...state.row })),
    },
    ordenReparacionItem: {
      deleteMany: vi.fn(async () => { state.items = []; }),
      createMany: vi.fn(async ({ data }) => { state.items = data; }),
      findMany: vi.fn(async () => state.items),
    },
    ordenReparacionMaterial: {
      deleteMany: vi.fn(async () => { state.materials = []; }),
      createMany: vi.fn(async ({ data }) => { state.materials = data; }),
      findMany: vi.fn(async () => state.materials),
    },
    ordenReparacionEquipo: { findMany: vi.fn(async () => []) },
    piezaReparacion: { findMany: vi.fn(async () => []) },
    producto: { findMany: vi.fn(async () => [{ id: 'p1' }]) },
  };
  return { state, tx, db: { ...tx, $transaction: vi.fn(async (callback) => callback(tx)) } };
});
vi.mock('@/lib/prisma', () => ({ default: db, prisma: db }));
vi.mock('@/lib/api/client', () => ({ getAuthenticatedContext: vi.fn(async () => ({ tenantId: 't1', userId: 'u1' })) }));
vi.mock('@/lib/auth-middleware', () => ({ withAuth: (fn: unknown) => fn }));
vi.mock('@/lib/notifications', () => ({ notifyOrdenStatusChange: vi.fn() }));
vi.mock('@/lib/upload/cloudinary-admin', () => ({ syncOwnerAssets: vi.fn() }));
import { updateOrdenReparacion } from './ordenes';
import { PUT } from '@/app/api/reparaciones/ordenes/[id]/route';

async function update(path: 'web' | 'api', input: Record<string, unknown>) {
  if (path === 'web') return updateOrdenReparacion('o1', input);
  const response = await PUT(new NextRequest('http://localhost/reparaciones/ordenes/o1', {
    method: 'PUT', body: JSON.stringify(input), headers: { 'Content-Type': 'application/json' },
  }), { params: Promise.resolve({ id: 'o1' }) });
  expect(response.status).toBe(200);
  return response.json();
}
const totals = () => ['subtotal', 'descuento', 'total'].map(key => Number(state.row[key]));
describe.each(['web', 'api'] as const)('repair totals %s', path => {
  beforeEach(() => {
    state.row = { id: 'o1', tenantId: 't1', subtotal: 100, descuento: 25, total: 75, esGarantia: false, moneda: 'USD' };
    state.items = [{ precio: 100 }];
    state.materials = [];
    vi.clearAllMocks();
  });
  it('153 derives new total after line changes and retains existing discount', async () => {
    await update(path, { items: [{ precio: 150 }] });
    expect(totals()).toEqual([150, 25, 125]);
  });
  it('154 preserves discount and total on diagnostic-only update', async () => {
    await update(path, { diagnosticoTecnico: 'Revisión' });
    expect(totals()).toEqual([100, 25, 75]);
  });
  it('guarantee always sets customer total zero', async () => {
    await update(path, { esGarantia: true, items: [{ precio: 150 }] });
    expect(totals()).toEqual([150, 150, 0]);
  });
  it('explicit zero discount is not interpreted as omitted', async () => {
    await update(path, { descuento: 0 });
    expect(totals()).toEqual([100, 0, 100]);
  });
  it('material extended amount is derived from quantity and unit cost', async () => {
    await update(path, { materiales: [{ productoId: 'p1', cantidad: 3, precioUnitario: '0.1', total: 0.29 }] });
    expect(totals()).toEqual([100.3, 25, 75.3]);
    expect(Number(state.materials[0].total)).toBe(0.3);
  });
});
