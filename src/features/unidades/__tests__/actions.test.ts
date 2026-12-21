/**
 * @description Tests unitarios para Server Actions de unidades (v2 tenant-scoped).
 *
 * Cubre:
 * - CRUD básico (list, get, create, update, delete)
 * - Tenant scoping (cross-tenant isolation)
 * - Unicidad de nombre y símbolo scoped por tenant (CONFLICT)
 * - Validación Zod (VALIDATION_ERROR)
 * - Autenticación requerida (AUTH_REQUIRED)
 * - Self-update permitido
 * - Delete bloqueado si la unidad está en uso (IN_USE)
 * - P2002 Prisma error fallback (race condition)
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { expectActionFailure, expectActionSuccess } from '@/test/action-response';
import type { Prisma, Unidad } from '@/generated/prisma/client';

const { queryRaw, findUnidad } = vi.hoisted(() => ({
  queryRaw: vi.fn<(query: TemplateStringsArray | Prisma.Sql) => Promise<unknown>>(),
  findUnidad: vi.fn<(args: Prisma.UnidadFindUniqueArgs) => Promise<Unidad | null>>(),
}));

vi.mock('@/lib/server-actions/get-current-user');
vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));
vi.mock('@/lib/prisma', () => ({
  prisma: {
    unidad: {
      findMany: vi.fn(),
      findUnique: findUnidad,
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    unidadConversion: {
      findMany: vi.fn(),
    },
    producto: {
      count: vi.fn(),
      findMany: vi.fn(),
    },
    $queryRaw: queryRaw,
    $transaction: vi.fn(),
  },
}));

import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { prisma } from '@/lib/prisma';
import {
  getUnidadesAction,
  getUnidadByIdAction,
  createUnidadAction,
  updateUnidadAction,
  deleteUnidadAction,
} from '@/features/unidades/actions';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import type { UnidadDimension } from '@/features/unidades/schemas';

const TENANT_A = 'tenant-a';
const TENANT_B = 'tenant-b';
const dimensionTransactionOrder: string[] = [];

function mockProductReferenceState(hasProductReference: boolean, hasForeignProductReference = false) {
  queryRaw.mockImplementation(async (query) => {
    const sql = Array.isArray(query)
      ? query.join('')
      : typeof query === 'object' && query !== null && 'sql' in query
        ? String(query.sql)
        : '';
    if (sql.includes('FOR UPDATE')) return [{ unidadId: 'uni-1' }];
    return [{ hasProductReference, hasForeignProductReference }];
  });
}

function mockCurrentUnitDimension(dimension: UnidadDimension) {
  vi.mocked(prisma.unidad.findUnique).mockResolvedValue({ ...mockUnidadRow, dimension });
}

function expectDimensionConflict(result: Awaited<ReturnType<typeof updateUnidadAction>>) {
  expect(result.success).toBe(false);
  expect(expectActionFailure(result).error!.code).toBe('CONFLICT');
  expect(prisma.unidad.update).not.toHaveBeenCalled();
}

function mockUnitConversions(
  conversions: Array<{ unidadId: string; baseUnidadId: string; productoId: string; tenantId: string }>,
  otherUnits: Array<{ unidadId: string; dimension: UnidadDimension }> = []
) {
  vi.mocked(prisma.unidadConversion.findMany).mockResolvedValue(conversions as never);
  vi.mocked(prisma.unidad.findMany).mockResolvedValue(otherUnits as never);
}

const mockUserA: AuthenticatedUser = {
  userId: 'user-a',
  name: 'User A',
  email: 'a@test.com',
  role: 'admin',
  isActive: true,
  tenantId: TENANT_A,
  tenantRole: 'manager',
};

const mockUnidadRow: Unidad = {
  unidadId: 'uni-1',
  tenantId: TENANT_A,
  nombre: 'Kilogramo',
  simbolo: 'kg',
  dimension: 'UNKNOWN',
  createdAt: new Date('2025-01-01'),
  updatedAt: new Date('2025-01-01'),
};

const mockUnidadRow2: Unidad = {
  unidadId: 'uni-2',
  tenantId: TENANT_A,
  nombre: 'Libra',
  simbolo: 'lb',
  dimension: 'UNKNOWN',
  createdAt: new Date('2025-01-01'),
  updatedAt: new Date('2025-01-01'),
};

const mockUnidadTenantB: Unidad = {
  unidadId: 'uni-b1',
  tenantId: TENANT_B,
  nombre: 'Tonelada',
  simbolo: 't',
  dimension: 'UNKNOWN',
  createdAt: new Date('2025-01-01'),
  updatedAt: new Date('2025-01-01'),
};

// Helper: crea un error tipo Prisma P2002
function makeP2002(targetFields: string[]) {
  const err = new Error('Unique constraint failed') as Error & Record<string, unknown>;
  err.name = 'PrismaClientKnownRequestError';
  err.code = 'P2002';
  (err as any).meta = { target: targetFields };
  return err;
}

describe('Unidades Server Actions (tenant-scoped v2)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getCurrentUser).mockResolvedValue(mockUserA);
    // Por defecto: no hay duplicados, no hay productos en uso
    vi.mocked(prisma.unidad.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.producto.count).mockResolvedValue(0);
    vi.mocked(prisma.$transaction).mockImplementation(async (callback, options) => {
      dimensionTransactionOrder.length = 0;
      if (typeof callback === 'function') {
        return callback(prisma as never);
      }
      return Promise.all(callback as never);
    });
    queryRaw.mockImplementation(async (query) => {
      const sql = Array.isArray(query)
        ? query.join('')
        : typeof query === 'object' && query !== null && 'sql' in query
          ? String(query.sql)
          : '';
      if (sql.includes('FOR UPDATE')) {
        dimensionTransactionOrder.push('unit-lock');
        return [{ unidadId: 'uni-1' }];
      }
      dimensionTransactionOrder.push('product-usage');
      return [{ hasProductReference: false, hasForeignProductReference: false }];
    });
    vi.mocked(prisma.producto.findMany).mockResolvedValue([]);
    vi.mocked(prisma.unidadConversion.findMany).mockResolvedValue([]);
    vi.mocked(prisma.unidad.findMany).mockResolvedValue([]);
  });

  // ══════════════════════════════════════════════════════
  // getUnidadesAction
  // ══════════════════════════════════════════════════════

  describe('getUnidadesAction', () => {
    it('retorna lista de unidades del tenant', async () => {
      vi.mocked(prisma.unidad.findMany).mockResolvedValue([mockUnidadRow]);

      const result = await getUnidadesAction();

      expect(result.success).toBe(true);
      expect(expectActionSuccess(result).data).toHaveLength(1);
      expect(expectActionSuccess(result).data![0].nombre).toBe('Kilogramo');
      // Verifica que filtró por tenantId
      expect(prisma.unidad.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { tenantId: TENANT_A },
        })
      );
    });

    it('retorna lista vacía si no hay unidades', async () => {
      vi.mocked(prisma.unidad.findMany).mockResolvedValue([]);

      const result = await getUnidadesAction();

      expect(result.success).toBe(true);
      expect(expectActionSuccess(result).data).toEqual([]);
    });

    it('filtra por tenant — no ve unidades de otro tenant', async () => {
      // findMany mock retorna solo las del tenant A
      vi.mocked(prisma.unidad.findMany).mockResolvedValue([mockUnidadRow]);

      const result = await getUnidadesAction();
      expect(expectActionSuccess(result).data).toHaveLength(1);
      expect(expectActionSuccess(result).data![0].tenantId).toBe(TENANT_A);
    });

    it('serializa fechas a ISO strings', async () => {
      vi.mocked(prisma.unidad.findMany).mockResolvedValue([mockUnidadRow]);

      const result = await getUnidadesAction();

      expect(result.success).toBe(true);
      expect(typeof expectActionSuccess(result).data![0].createdAt).toBe('string');
      expect(expectActionSuccess(result).data![0].createdAt).toBe(mockUnidadRow.createdAt.toISOString());
    });
  });

  // ══════════════════════════════════════════════════════
  // getUnidadByIdAction
  // ══════════════════════════════════════════════════════

  describe('getUnidadByIdAction', () => {
    it('retorna unidad por ID', async () => {
      vi.mocked(prisma.unidad.findUnique).mockResolvedValue(mockUnidadRow);

      const result = await getUnidadByIdAction('uni-1');

      expect(result.success).toBe(true);
      expect(expectActionSuccess(result).data!.nombre).toBe('Kilogramo');
    });

    it('retorna NOT_FOUND si no existe', async () => {
      vi.mocked(prisma.unidad.findUnique).mockResolvedValue(null);

      const result = await getUnidadByIdAction('uni-noexiste');

      expect(result.success).toBe(false);
      expect(expectActionFailure(result).error!.code).toBe('NOT_FOUND');
    });

    it('retorna NOT_FOUND si la unidad pertenece a otro tenant', async () => {
      vi.mocked(prisma.unidad.findUnique).mockResolvedValue(mockUnidadTenantB);

      const result = await getUnidadByIdAction('uni-b1');

      expect(result.success).toBe(false);
      expect(expectActionFailure(result).error!.code).toBe('NOT_FOUND');
    });
  });

  // ══════════════════════════════════════════════════════
  // createUnidadAction
  // ══════════════════════════════════════════════════════

  describe('createUnidadAction', () => {
    it('crea unidad exitosamente con tenantId', async () => {
      vi.mocked(prisma.unidad.create).mockResolvedValue(mockUnidadRow);

      const result = await createUnidadAction({ nombre: 'Kilogramo', simbolo: 'kg' });

      expect(result.success).toBe(true);
      // Debe haber verificado unicidad con tenantId
      expect(prisma.unidad.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            nombre: 'Kilogramo',
            tenantId: TENANT_A,
          }),
        })
      );
      // Debe incluir tenantId en el create
      expect(prisma.unidad.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            nombre: 'Kilogramo',
            simbolo: 'kg',
            tenantId: TENANT_A,
            dimension: 'UNKNOWN',
          }),
        })
      );
    });

    it('persists an explicitly selected dimension during creation', async () => {
      vi.mocked(prisma.unidad.create).mockResolvedValue({ ...mockUnidadRow, dimension: 'MASS' });

      const result = await createUnidadAction({
        nombre: 'Kilogramo',
        simbolo: 'kg',
        dimension: 'MASS',
      });

      expect(result.success).toBe(true);
      expect(prisma.unidad.create).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ dimension: 'MASS' }),
      }));
    });

    it('retorna error de validación si falta el nombre', async () => {
      const result = await createUnidadAction({ nombre: '', simbolo: 'kg' });

      expect(result.success).toBe(false);
      expect(expectActionFailure(result).error!.code).toBe('VALIDATION_ERROR');
    });

    it('retorna CONFLICT si el nombre ya existe en el tenant', async () => {
      vi.mocked(prisma.unidad.findFirst).mockResolvedValue(mockUnidadRow);

      const result = await createUnidadAction({ nombre: 'Kilogramo', simbolo: 'kg' });

      expect(result.success).toBe(false);
      expect(expectActionFailure(result).error!.code).toBe('CONFLICT');
      expect(expectActionFailure(result).error!.message).toContain('Kilogramo');
    });

    it('retorna CONFLICT si el símbolo ya existe en el tenant', async () => {
      vi.mocked(prisma.unidad.findFirst)
        .mockResolvedValueOnce(null) // nombre único
        .mockResolvedValueOnce(mockUnidadRow); // símbolo duplicado

      const result = await createUnidadAction({ nombre: 'NuevaUnidad', simbolo: 'kg' });

      expect(result.success).toBe(false);
      expect(expectActionFailure(result).error!.code).toBe('CONFLICT');
      expect(expectActionFailure(result).error!.message).toContain('kg');
    });

    it('permite mismo nombre en tenant diferente', async () => {
      // findFirst: el nombre no existe en TENANT_A → null → ok
      vi.mocked(prisma.unidad.findFirst).mockResolvedValue(null);
      vi.mocked(prisma.unidad.create).mockResolvedValue(mockUnidadRow);

      const result = await createUnidadAction({ nombre: 'Kilogramo', simbolo: 'kg' });

      expect(result.success).toBe(true);
      expect(prisma.unidad.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ tenantId: TENANT_A }),
        })
      );
    });

    it('maneja P2002 (race condition) como CONFLICT', async () => {
      // Pre-check pasa (no duplicado)
      vi.mocked(prisma.unidad.findFirst).mockResolvedValue(null);
      // Pero Prisma lanza P2002 por race condition
      vi.mocked(prisma.unidad.create).mockRejectedValue(makeP2002(['nombre']));

      const result = await createUnidadAction({ nombre: 'Kilogramo', simbolo: 'k' });

      expect(result.success).toBe(false);
      expect(expectActionFailure(result).error!.code).toBe('CONFLICT');
      expect(expectActionFailure(result).error!.message).toContain('Kilogramo');
    });

    it('maneja P2002 con target simbolo como CONFLICT', async () => {
      vi.mocked(prisma.unidad.findFirst).mockResolvedValue(null);
      vi.mocked(prisma.unidad.create).mockRejectedValue(makeP2002(['simbolo']));

      const result = await createUnidadAction({ nombre: 'Nuevo', simbolo: 'kg' });

      expect(result.success).toBe(false);
      expect(expectActionFailure(result).error!.code).toBe('CONFLICT');
      expect(expectActionFailure(result).error!.message).toContain('kg');
    });
  });

  // ══════════════════════════════════════════════════════
  // updateUnidadAction
  // ══════════════════════════════════════════════════════

  describe('updateUnidadAction', () => {
    beforeEach(() => {
      vi.mocked(prisma.unidad.findUnique).mockResolvedValue(mockUnidadRow);
    });

    it('actualiza unidad exitosamente', async () => {
      vi.mocked(prisma.unidad.update).mockResolvedValue({
        ...mockUnidadRow,
        nombre: 'Kilogramo Actualizado',
      });

      const result = await updateUnidadAction({
        unidadId: 'uni-1',
        nombre: 'Kilogramo Actualizado',
      });

      expect(result.success).toBe(true);
      expect(prisma.unidad.update).toHaveBeenCalled();
      expect(typeof expectActionSuccess(result).data!.createdAt).toBe('string');
    });

    it('preserves the current dimension for legacy updates that omit it', async () => {
      vi.mocked(prisma.unidad.findUnique).mockResolvedValue({
        ...mockUnidadRow,
        dimension: 'MASS',
      });
      vi.mocked(prisma.unidad.update).mockResolvedValue({
        ...mockUnidadRow,
        dimension: 'MASS',
        nombre: 'Kilogramo Actualizado',
      });

      const result = await updateUnidadAction({
        unidadId: 'uni-1',
        nombre: 'Kilogramo Actualizado',
      });

      expect(result.success).toBe(true);
      expect(prisma.unidad.update).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.not.objectContaining({ dimension: expect.anything() }),
      }));
    });

    it('rechecks an explicit no-op dimension inside the transaction before updating', async () => {
      vi.mocked(prisma.unidad.findUnique)
        .mockResolvedValueOnce({ ...mockUnidadRow, dimension: 'UNKNOWN' })
        .mockResolvedValueOnce({ ...mockUnidadRow, dimension: 'UNKNOWN' });
      vi.mocked(prisma.unidad.update).mockResolvedValue({ ...mockUnidadRow, dimension: 'UNKNOWN' });

      const result = await updateUnidadAction({ unidadId: 'uni-1', dimension: 'UNKNOWN' });

      expect(result.success).toBe(true);
      expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
        isolationLevel: 'ReadCommitted',
      });
      expect(prisma.producto.findMany).not.toHaveBeenCalled();
    });

    it('blocks a stale explicit UNKNOWN write after a concurrent classification', async () => {
      vi.mocked(prisma.unidad.findUnique)
        .mockResolvedValueOnce({ ...mockUnidadRow, dimension: 'UNKNOWN' })
        .mockResolvedValueOnce({ ...mockUnidadRow, dimension: 'COUNT' });
      mockProductReferenceState(true);

      const result = await updateUnidadAction({ unidadId: 'uni-1', dimension: 'UNKNOWN' });

      expect(result.success).toBe(false);
      expect(expectActionFailure(result).error!.code).toBe('CONFLICT');
      expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
        isolationLevel: 'ReadCommitted',
      });
      expect(prisma.unidad.update).not.toHaveBeenCalled();
    });

    it('locks the tenant-owned unit before the transaction rereads it', async () => {
      vi.mocked(prisma.unidad.findUnique).mockResolvedValue({
        ...mockUnidadRow,
        dimension: 'UNKNOWN',
      });
      let findUniqueCalls = 0;
      findUnidad.mockImplementation(async () => {
        const callNumber = findUniqueCalls++;
        dimensionTransactionOrder.push('unit-reread');
        return callNumber === 0
          ? { ...mockUnidadRow, dimension: 'UNKNOWN' }
          : { ...mockUnidadRow, dimension: 'UNKNOWN' };
      });
      vi.mocked(prisma.unidad.update).mockResolvedValue({ ...mockUnidadRow, dimension: 'MASS' });

      const result = await updateUnidadAction({ unidadId: 'uni-1', dimension: 'MASS' });

      expect(result.success).toBe(true);
      expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
        isolationLevel: 'ReadCommitted',
      });
      expect(dimensionTransactionOrder.slice(0, 2)).toEqual(['unit-lock', 'unit-reread']);
    });

    it('fails closed for a foreign-tenant product reference without exposing its identity', async () => {
      mockCurrentUnitDimension('UNKNOWN');
      vi.mocked(prisma.unidad.update).mockResolvedValue({ ...mockUnidadRow, dimension: 'MASS' });
      queryRaw
        .mockResolvedValueOnce([{ unidadId: 'uni-1' }])
        .mockResolvedValueOnce([{
          hasProductReference: true,
          hasForeignProductReference: true,
        }]);

      const result = await updateUnidadAction({ unidadId: 'uni-1', dimension: 'MASS' });

      expect(result.success).toBe(false);
      expect(expectActionFailure(result).error!.code).toBe('CONFLICT');
      expect(expectActionFailure(result).error!.message).not.toContain('prod-foreign');
      expect(prisma.unidad.update).not.toHaveBeenCalled();
    });

    it('allows UNKNOWN-to-known classification when every referenced conversion is compatible', async () => {
      mockCurrentUnitDimension('UNKNOWN');
      mockProductReferenceState(true);
      mockUnitConversions(
        [{ unidadId: 'uni-1', baseUnidadId: 'unit-base', productoId: 'prod-1', tenantId: TENANT_A }],
        [{ unidadId: 'unit-base', dimension: 'MASS' }]
      );
      vi.mocked(prisma.unidad.update).mockResolvedValue({
        ...mockUnidadRow,
        dimension: 'MASS',
      });

      const result = await updateUnidadAction({ unidadId: 'uni-1', dimension: 'MASS' });

      expect(result.success).toBe(true);
      expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
        isolationLevel: 'ReadCommitted',
      });
      expect(prisma.unidadConversion.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ tenantId: TENANT_A }),
      }));
      expect(prisma.unidad.update).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ dimension: 'MASS' }),
      }));
    });

    it.each([
      ['known-to-known', 'MASS', 'VOLUME'],
      ['known-to-unknown', 'MASS', 'UNKNOWN'],
    ] as const)('blocks %s reclassification while a product uses the unit', async (_label, current, next) => {
      vi.mocked(prisma.unidad.findUnique).mockResolvedValue({
        ...mockUnidadRow,
        dimension: current,
      });
      mockProductReferenceState(true);

      const result = await updateUnidadAction({
        unidadId: 'uni-1',
        dimension: next as 'MASS' | 'VOLUME' | 'UNKNOWN',
      });

      expectDimensionConflict(result);
    });

    it.each([
      ['source', 'uni-1', 'unit-base', 'unit-base'],
      ['base', 'unit-source', 'uni-1', 'unit-source'],
    ])('rejects an incompatible %s conversion endpoint when classifying UNKNOWN', async (
      _position,
      sourceUnitId,
      baseUnitId,
      otherUnitId
    ) => {
      mockCurrentUnitDimension('UNKNOWN');
      mockUnitConversions(
        [{ unidadId: sourceUnitId, baseUnidadId: baseUnitId, productoId: 'prod-1', tenantId: TENANT_A }],
        [{ unidadId: otherUnitId, dimension: 'VOLUME' }]
      );

      const result = await updateUnidadAction({ unidadId: 'uni-1', dimension: 'MASS' });

      expectDimensionConflict(result);
    });

    it('allows an identity conversion while classifying an UNKNOWN unit', async () => {
      mockCurrentUnitDimension('UNKNOWN');
      mockUnitConversions([
        { unidadId: 'uni-1', baseUnidadId: 'uni-1', productoId: 'prod-1', tenantId: TENANT_A },
      ]);
      vi.mocked(prisma.unidad.update).mockResolvedValue({
        ...mockUnidadRow,
        dimension: 'COUNT',
      });

      const result = await updateUnidadAction({ unidadId: 'uni-1', dimension: 'COUNT' });

      expect(result.success).toBe(true);
      expect(prisma.unidad.findMany).not.toHaveBeenCalled();
    });

    it('blocks a dimension change when the unit is used as a conversion base', async () => {
      mockCurrentUnitDimension('MASS');
      mockUnitConversions([
        { unidadId: 'unit-source', baseUnidadId: 'uni-1', productoId: 'prod-1', tenantId: TENANT_A },
      ]);

      const result = await updateUnidadAction({ unidadId: 'uni-1', dimension: 'VOLUME' });

      expectDimensionConflict(result);
    });

    it('allows a known-to-known dimension change when the unit is unused', async () => {
      vi.mocked(prisma.unidad.findUnique).mockResolvedValue({
        ...mockUnidadRow,
        dimension: 'MASS',
      });
      vi.mocked(prisma.unidad.update).mockResolvedValue({
        ...mockUnidadRow,
        dimension: 'VOLUME',
      });

      const result = await updateUnidadAction({ unidadId: 'uni-1', dimension: 'VOLUME' });

      expect(result.success).toBe(true);
      expect(prisma.unidad.update).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ dimension: 'VOLUME' }),
      }));
    });

    it('retorna NOT_FOUND si no existe', async () => {
      vi.mocked(prisma.unidad.findUnique).mockResolvedValue(null);

      const result = await updateUnidadAction({
        unidadId: 'uni-noexiste',
        nombre: 'Test',
      });

      expect(result.success).toBe(false);
      expect(expectActionFailure(result).error!.code).toBe('NOT_FOUND');
    });

    it('retorna NOT_FOUND si pertenece a otro tenant', async () => {
      vi.mocked(prisma.unidad.findUnique).mockResolvedValue(mockUnidadTenantB);

      const result = await updateUnidadAction({
        unidadId: 'uni-b1',
        nombre: 'Test',
      });

      expect(result.success).toBe(false);
      expect(expectActionFailure(result).error!.code).toBe('NOT_FOUND');
    });

    it('retorna CONFLICT si el nombre conflictúa con otra unidad del tenant', async () => {
      vi.mocked(prisma.unidad.findFirst).mockResolvedValue(mockUnidadRow2);

      const result = await updateUnidadAction({
        unidadId: 'uni-1',
        nombre: 'Libra',
      });

      expect(result.success).toBe(false);
      expect(expectActionFailure(result).error!.code).toBe('CONFLICT');
      expect(expectActionFailure(result).error!.message).toContain('Libra');
    });

    it('permite self-update (mismo nombre, mismo id, mismo tenant)', async () => {
      vi.mocked(prisma.unidad.findFirst).mockResolvedValue(null);
      vi.mocked(prisma.unidad.update).mockResolvedValue({ ...mockUnidadRow, nombre: 'Kilogramo' });

      const result = await updateUnidadAction({
        unidadId: 'uni-1',
        nombre: 'Kilogramo',
      });

      expect(result.success).toBe(true);
      expect(prisma.unidad.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            nombre: 'Kilogramo',
            tenantId: TENANT_A,
            NOT: { unidadId: 'uni-1' },
          }),
        })
      );
    });

    it('retorna CONFLICT si el símbolo conflictúa con otra unidad', async () => {
      vi.mocked(prisma.unidad.findFirst).mockResolvedValue(mockUnidadRow2);

      const result = await updateUnidadAction({
        unidadId: 'uni-1',
        simbolo: 'lb',
      });

      expect(result.success).toBe(false);
      expect(expectActionFailure(result).error!.code).toBe('CONFLICT');
      expect(expectActionFailure(result).error!.message).toContain('lb');
    });

    it('maneja P2002 en update como CONFLICT', async () => {
      vi.mocked(prisma.unidad.findFirst).mockResolvedValue(null);
      vi.mocked(prisma.unidad.update).mockRejectedValue(makeP2002(['nombre']));

      const result = await updateUnidadAction({
        unidadId: 'uni-1',
        nombre: 'X',
      });

      expect(result.success).toBe(false);
      expect(expectActionFailure(result).error!.code).toBe('CONFLICT');
    });
  });

  // ══════════════════════════════════════════════════════
  // deleteUnidadAction
  // ══════════════════════════════════════════════════════

  describe('deleteUnidadAction', () => {
    it('elimina unidad exitosamente', async () => {
      vi.mocked(prisma.unidad.findUnique).mockResolvedValue(mockUnidadRow);
      vi.mocked(prisma.producto.count).mockResolvedValue(0);
      vi.mocked(prisma.unidad.delete).mockResolvedValue(mockUnidadRow);

      const result = await deleteUnidadAction('uni-1');

      expect(result.success).toBe(true);
      expect(expectActionSuccess(result).data).toEqual({ id: 'uni-1', eliminado: true });
      expect(prisma.producto.count).toHaveBeenCalledWith({
        where: { unidadId: 'uni-1' },
      });
      expect(prisma.unidad.delete).toHaveBeenCalledWith(
        expect.objectContaining({ where: { unidadId: 'uni-1' } })
      );
    });

    it('retorna NOT_FOUND si no existe', async () => {
      vi.mocked(prisma.unidad.findUnique).mockResolvedValue(null);

      const result = await deleteUnidadAction('uni-noexiste');

      expect(result.success).toBe(false);
      expect(expectActionFailure(result).error!.code).toBe('NOT_FOUND');
    });

    it('retorna NOT_FOUND si pertenece a otro tenant', async () => {
      vi.mocked(prisma.unidad.findUnique).mockResolvedValue(mockUnidadTenantB);

      const result = await deleteUnidadAction('uni-b1');

      expect(result.success).toBe(false);
      expect(expectActionFailure(result).error!.code).toBe('NOT_FOUND');
    });

    it('retorna IN_USE si hay productos que usan la unidad', async () => {
      vi.mocked(prisma.unidad.findUnique).mockResolvedValue(mockUnidadRow);
      vi.mocked(prisma.producto.count).mockResolvedValue(5);

      const result = await deleteUnidadAction('uni-1');

      expect(result.success).toBe(false);
      expect(expectActionFailure(result).error!.code).toBe('IN_USE');
      expect(expectActionFailure(result).error!.message).toBe(
        'No se puede eliminar: está en uso por 5 producto(s)'
      );
    });

    it('retorna IN_USE con conteo correcto para 1 producto', async () => {
      vi.mocked(prisma.unidad.findUnique).mockResolvedValue(mockUnidadRow);
      vi.mocked(prisma.producto.count).mockResolvedValue(1);

      const result = await deleteUnidadAction('uni-1');

      expect(result.success).toBe(false);
      expect(expectActionFailure(result).error!.code).toBe('IN_USE');
      expect(expectActionFailure(result).error!.message).toContain('1 producto');
    });
  });

  // ══════════════════════════════════════════════════════
  // Auth requerido
  // ══════════════════════════════════════════════════════

  describe('auth requerido', () => {
    it('getUnidadesAction retorna AUTH_REQUIRED si no hay usuario', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(null);

      const result = await getUnidadesAction();

      expect(result.success).toBe(false);
      expect(expectActionFailure(result).error!.code).toBe('AUTH_REQUIRED');
    });

    it('createUnidadAction retorna AUTH_REQUIRED si no hay usuario', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(null);

      const result = await createUnidadAction({ nombre: 'X', simbolo: 'x' });

      expect(result.success).toBe(false);
      expect(expectActionFailure(result).error!.code).toBe('AUTH_REQUIRED');
    });

    it('deleteUnidadAction retorna AUTH_REQUIRED si no hay usuario', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(null);

      const result = await deleteUnidadAction('any-id');

      expect(result.success).toBe(false);
      expect(expectActionFailure(result).error!.code).toBe('AUTH_REQUIRED');
    });
  });
});
