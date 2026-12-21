/**
 * @description Tests para las Server Actions del borrador de inicialización.
 * El tenant se deriva del usuario autenticado y el gate de apertura se aplica
 * en servidor; el cliente nunca envía el tenant.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { expectActionFailure, expectActionSuccess } from '@/test/action-response';

vi.mock('@/lib/server-actions/get-current-user');
vi.mock('@/features/contabilidad/services/initialization-idempotency', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/features/contabilidad/services/initialization-idempotency')>();
  return {
    ...actual,
    guardarBorradorInicializacion: vi.fn(),
    obtenerBorradorInicializacion: vi.fn(),
    obtenerBorradorActualInicializacion: vi.fn(),
  };
});

import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import {
  guardarBorradorInicializacion,
  obtenerBorradorActualInicializacion,
  obtenerBorradorInicializacion,
} from '@/features/contabilidad/services/initialization-idempotency';
import {
  guardarBorradorInicializacionAction,
  obtenerBorradorActualInicializacionAction,
  obtenerBorradorInicializacionAction,
} from '@/features/contabilidad/actions-inicializacion-borrador';

const mockUser: AuthenticatedUser = {
  userId: 'u1',
  name: 'Test User',
  email: 'test@test.com',
  role: 'admin',
  isActive: true,
  tenantId: 't1',
  tenantRole: 'manager',
};

const deniedUser: AuthenticatedUser = {
  ...mockUser,
  role: 'regularUser',
  tenantRole: 'dependiente',
  permissions: new Set<string>(),
};

const savedDraft = {
  idempotencyKey: 'draft-1',
  payloadHash: 'a'.repeat(64),
  estado: 'BORRADOR' as const,
  borrador: { fechaCorte: '2026-11-01', monedaFuncional: 'CUP' },
};

describe('Acciones del borrador de inicialización', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
    vi.mocked(guardarBorradorInicializacion).mockResolvedValue(savedDraft);
    vi.mocked(obtenerBorradorInicializacion).mockResolvedValue(savedDraft);
    vi.mocked(obtenerBorradorActualInicializacion).mockResolvedValue(savedDraft);
  });

  it('guardar deriva el tenant del usuario y devuelve el borrador', async () => {
    const result = await guardarBorradorInicializacionAction({
      idempotencyKey: 'draft-1',
      borrador: { fechaCorte: '2026-11-01', monedaFuncional: 'CUP' },
    });
    expectActionSuccess(result);
    expect(guardarBorradorInicializacion).toHaveBeenCalledWith({
      tenantId: 't1',
      idempotencyKey: 'draft-1',
      borrador: { fechaCorte: '2026-11-01', monedaFuncional: 'CUP' },
      usuarioId: 'u1',
    });
    expect(expectActionSuccess(result).data).toMatchObject({ idempotencyKey: 'draft-1', estado: 'BORRADOR' });
  });

  it('no guarda secciones que el plan del tenant no incluye', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue({
      ...mockUser,
      role: 'regularUser',
      permissions: new Set(['financiero.apertura.aprobar']),
      planFeatures: { contabilidad: true },
    } as AuthenticatedUser);
    const result = await guardarBorradorInicializacionAction({
      idempotencyKey: 'inventory-draft',
      borrador: {
        inventario: [{
          referenciaFila: 'stock-1', productoId: 'prod-1', almacenId: 'wh-1',
          loteCodigo: 'opening-1', cantidad: '1', costoUnitario: '0', moneda: 'CUP',
        }],
      },
    });
    expect(expectActionFailure(result).error).toMatchObject({ code: 'FEATURE_NOT_AVAILABLE' });
    expect(guardarBorradorInicializacion).not.toHaveBeenCalled();
  });

  it('guardar rechaza un tenantId enviado por el cliente', async () => {
    const result = await guardarBorradorInicializacionAction({
      idempotencyKey: 'draft-1',
      borrador: { fechaCorte: '2026-11-01' },
      tenantId: 'otro-tenant',
    } as never);
    expectActionFailure(result);
    expect(guardarBorradorInicializacion).not.toHaveBeenCalled();
  });

  it('guardar sin permiso de apertura se rechaza con FORBIDDEN', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue(deniedUser);
    const result = await guardarBorradorInicializacionAction({
      idempotencyKey: 'draft-1',
      borrador: { fechaCorte: '2026-11-01' },
    });
    const failure = expectActionFailure(result);
    expect(failure.error).toMatchObject({ code: 'FORBIDDEN' });
    expect(guardarBorradorInicializacion).not.toHaveBeenCalled();
  });

  it('guardar sin usuario autenticado se rechaza', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue(null);
    const result = await guardarBorradorInicializacionAction({
      idempotencyKey: 'draft-1',
      borrador: { fechaCorte: '2026-11-01' },
    });
    expectActionFailure(result);
    expect(guardarBorradorInicializacion).not.toHaveBeenCalled();
  });

  it('obtener devuelve el borrador del tenant del usuario', async () => {
    const result = await obtenerBorradorInicializacionAction({ idempotencyKey: 'draft-1' });
    const success = expectActionSuccess(result);
    expect(obtenerBorradorInicializacion).toHaveBeenCalledWith({ tenantId: 't1', idempotencyKey: 'draft-1' });
    expect(success.data).toMatchObject({ idempotencyKey: 'draft-1' });
  });

  it('obtener sin borrador devuelve éxito con null', async () => {
    vi.mocked(obtenerBorradorInicializacion).mockResolvedValue(null);
    const result = await obtenerBorradorInicializacionAction({ idempotencyKey: 'draft-1' });
    const success = expectActionSuccess(result);
    expect(success.data).toBeNull();
  });

  it('obtener sin permiso de apertura se rechaza con FORBIDDEN', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue(deniedUser);
    const result = await obtenerBorradorInicializacionAction({ idempotencyKey: 'draft-1' });
    const failure = expectActionFailure(result);
    expect(failure.error).toMatchObject({ code: 'FORBIDDEN' });
    expect(obtenerBorradorInicializacion).not.toHaveBeenCalled();
  });

  it('obtener actual devuelve el borrador del tenant sin conocer su clave', async () => {
    const result = await obtenerBorradorActualInicializacionAction();
    const success = expectActionSuccess(result);
    expect(obtenerBorradorActualInicializacion).toHaveBeenCalledWith({ tenantId: 't1' });
    expect(success.data).toMatchObject({ idempotencyKey: 'draft-1' });
  });

  it('obtener actual sin borrador devuelve éxito con null', async () => {
    vi.mocked(obtenerBorradorActualInicializacion).mockResolvedValue(null);
    const result = await obtenerBorradorActualInicializacionAction();
    const success = expectActionSuccess(result);
    expect(success.data).toBeNull();
  });

  it('obtener actual sin permiso de apertura se rechaza con FORBIDDEN', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue(deniedUser);
    const result = await obtenerBorradorActualInicializacionAction();
    const failure = expectActionFailure(result);
    expect(failure.error).toMatchObject({ code: 'FORBIDDEN' });
    expect(obtenerBorradorActualInicializacion).not.toHaveBeenCalled();
  });
});
