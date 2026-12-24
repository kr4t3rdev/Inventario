import { beforeEach, describe, expect, it, vi } from 'vitest';
import { expectActionFailure, expectActionSuccess } from '@/test/action-response';

vi.mock('@/features/contabilidad/services/accounting-tenant-lock-service', () => ({ acquireAccountingTenantLock: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/server-actions/get-current-user', () => ({ getCurrentUser: vi.fn() }));
vi.mock('@/lib/prisma', () => ({
  prisma: {
    $transaction: vi.fn(),
    almacen: { findFirst: vi.fn() },
    ubicacion: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
  },
}));

import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { prisma } from '@/lib/prisma';
import {
  createUbicacionAction,
  deleteUbicacionAction,
  getUbicacionesHijasAction,
  updateUbicacionAction,
} from '@/features/inventario/actions-ubicaciones';

const manager: NonNullable<Awaited<ReturnType<typeof getCurrentUser>>> = {
  userId: 'user-1',
  name: 'Manager',
  email: 'manager@test.com',
  role: 'regularUser',
  isActive: true,
  tenantId: 'tenant-1',
  tenantRole: 'manager',
  planFeatures: { 'ubicaciones-avanzadas': true },
};

describe('getUbicacionesHijasAction', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.$transaction).mockImplementation((async (cb: (tx: typeof prisma) => unknown) => cb(prisma)) as never);
    vi.mocked(getCurrentUser).mockResolvedValue(manager);
    vi.mocked(prisma.almacen.findFirst).mockResolvedValue({ almacenId: 'alm-1' } as never);
    vi.mocked(prisma.ubicacion.findMany).mockResolvedValue([
      { id: 'hoja-general', nombre: 'General', parentId: 'zona-1' },
      { id: 'hoja-a1', nombre: 'A-1', parentId: 'pasillo-a' },
    ] as never);
  });

  it('devuelve solo hojas del almacén y tenant activo', async () => {
    const response = await getUbicacionesHijasAction({ almacenId: 'alm-1' });

    expect(response.success).toBe(true);
    expect(expectActionSuccess(response).data).toHaveLength(2);
    expect(prisma.ubicacion.findMany).toHaveBeenCalledWith({
      where: {
        tenantId: 'tenant-1',
        almacenId: 'alm-1',
        children: { none: {} },
      },
      select: { id: true, nombre: true, parentId: true },
      orderBy: [{ nombre: 'asc' }, { id: 'asc' }],
    });
  });

  it('rechaza almacenes de otro tenant', async () => {
    vi.mocked(prisma.almacen.findFirst).mockResolvedValue(null as never);

    const response = await getUbicacionesHijasAction({ almacenId: 'alm-otro' });

    expect(response.success).toBe(false);
    expect(expectActionFailure(response).error?.code).toBe('NOT_FOUND');
    expect(prisma.ubicacion.findMany).not.toHaveBeenCalled();
  });

  it('bloquea el acceso si el plan no incluye ubicaciones avanzadas', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue({
      ...manager,
      planFeatures: { 'ubicaciones-avanzadas': false },
    });

    const response = await getUbicacionesHijasAction({ almacenId: 'alm-1' });

    expect(response.success).toBe(false);
    expect(expectActionFailure(response).error?.code).toBe('FEATURE_NOT_AVAILABLE');
    expect(prisma.almacen.findFirst).not.toHaveBeenCalled();
  });

  it('crea una raíz tenant-scoped después de validar el almacén', async () => {
    vi.mocked(prisma.ubicacion.create).mockResolvedValue({
      id: 'zona-nueva', tenantId: 'tenant-1', almacenId: 'alm-1', parentId: null,
    } as never);

    const response = await createUbicacionAction({
      almacenId: 'alm-1', nombre: 'Zona A', tipo: 'ZONA',
    });

    expect(response.success).toBe(true);
    expect(prisma.ubicacion.create).toHaveBeenCalledWith({
      data: {
        tenantId: 'tenant-1', almacenId: 'alm-1', parentId: null,
        nombre: 'Zona A', tipo: 'ZONA',
      },
    });
  });

  it('rechaza crear un nivel tres de ubicaciones', async () => {
    vi.mocked(prisma.almacen.findFirst).mockResolvedValueOnce({ almacenId: 'alm-1' } as never);
    vi.mocked(prisma.ubicacion.findFirst).mockResolvedValueOnce({
      id: 'hoja', parentId: 'zona',
    } as never);

    const response = await createUbicacionAction({
      almacenId: 'alm-1', parentId: 'hoja', nombre: 'Nivel tres', tipo: 'HOJA',
    });

    expect(response.success).toBe(false);
    expect(expectActionFailure(response).error?.code).toBe('UBICACION_NIVEL_MAXIMO');
    expect(prisma.ubicacion.create).not.toHaveBeenCalled();
  });

  it('rechaza editar si el nuevo padre es ya una hoja', async () => {
    vi.mocked(prisma.ubicacion.findFirst)
      .mockResolvedValueOnce({ id: 'zona-b', parentId: null } as never)
      .mockResolvedValueOnce({ id: 'hoja-a', parentId: 'zona-a' } as never);

    const response = await updateUbicacionAction({
      id: 'hoja-b', nombre: 'Estante B', parentId: 'hoja-a',
    });

    expect(response.success).toBe(false);
    expect(expectActionFailure(response).error?.code).toBe('UBICACION_NIVEL_MAXIMO');
    expect(prisma.ubicacion.update).not.toHaveBeenCalled();
  });

  it('bloquea eliminar ubicaciones con stock, movimientos o hijos', async () => {
    vi.mocked(prisma.ubicacion.findFirst).mockResolvedValue({
      id: 'zona-1',
      _count: { children: 0, stockDetalles: 1, movimientos: 0, ajustes: 0, conteos: 0, reglasPutaway: 0 },
    } as never);

    const response = await deleteUbicacionAction('zona-1');

    expect(response.success).toBe(false);
    expect(expectActionFailure(response).error?.code).toBe('UBICACION_EN_USO');
    expect(prisma.ubicacion.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'zona-1', tenantId: 'tenant-1' },
    }));
    expect(prisma.ubicacion.delete).not.toHaveBeenCalled();
  });
});
