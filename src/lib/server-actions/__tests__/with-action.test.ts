/**
 * @description Tests unitarios para el wrapper withAction() de Server Actions.
 * Sigue TDD estricto: RED → GREEN → REFACTOR.
 *
 * Escenarios cubiertos:
 * 1. Éxito: action completa → { success: true, data }
 * 2. No auth: getCurrentUser retorna null → AUTH_REQUIRED
 * 3. ZodError: validation errors → VALIDATION_ERROR con field errors
 * 4. PrismaClientKnownRequestError: errores de BD → mensaje y código
 * 5. PrismaClientValidatonError: error de validación de Prisma
 * 6. Error genérico: error desconocido → INTERNAL_ERROR
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { expectActionFailure, expectActionSuccess } from '@/test/action-response';
import { ZodError, z } from 'zod';
import { Prisma } from '@/generated/prisma/client';

// Mockeamos getCurrentUser ANTES de importar withAction
vi.mock('@/lib/server-actions/get-current-user');

// Mockeamos Sentry para verificar qué errores se reportan
vi.mock('@sentry/nextjs', () => ({
	captureException: vi.fn(),
	logger: { info: vi.fn() },
	getGlobalScope: () => ({ getScopeData: () => ({ attributes: {} }) }),
	getCurrentScope: () => ({ getScopeData: () => ({ attributes: {} }) }),
	getIsolationScope: () => ({ getScopeData: () => ({ attributes: {} }) }),
}));

import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { withAction } from '@/lib/server-actions/with-action';
import { ActionError } from '@/lib/server-actions/types';
import { captureException } from '@sentry/nextjs';
import { logger } from '@sentry/nextjs';
import { PeriodoError } from '@/lib/services/periodo-contable-types';
import type { AuthenticatedUser } from '@/lib/auth-middleware';

// ─── Helpers ───────────────────────────────────────────────

const mockUser: AuthenticatedUser = {
  userId: 'user-test-1',
  name: 'Test User',
  email: 'test@example.com',
  role: 'admin',
  isActive: true,
  tenantId: 'tenant-test-1',
  tenantRole: 'manager',
};

/** Crea un ZodError con field errors específicos para testing */
function makeZodError(): ZodError {
  try {
    z.object({
      nombre: z.string().min(3, 'Mínimo 3 caracteres'),
      precio: z.number().positive('Debe ser positivo'),
    }).parse({ nombre: 'AB', precio: -5 });
    throw new Error('Zod debería haber lanzado');
  } catch (e) {
    return e as ZodError;
  }
}

/** Crea un PrismaClientKnownRequestError para testing */
function makePrismaKnownError(code: string, meta?: Record<string, unknown>) {
  return new Prisma.PrismaClientKnownRequestError(
    `Prisma error: ${code}`,
    {
      code,
      clientVersion: '5.0.0',
      meta,
      batchRequestIdx: undefined,
    }
  );
}

// ─── Tests ─────────────────────────────────────────────────

describe('withAction()', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // ─── Éxito ──────────────────────────────────────

  describe('cuando la acción tiene éxito', () => {
    it('retorna { success: true, data } con el resultado de la acción', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);

      const wrapped = withAction(async (input: string, user) => {
        return { mensaje: input, userId: user.userId };
      });

      const result = await wrapped('hola');

      expect(result).toEqual({
        success: true,
        data: { mensaje: 'hola', userId: 'user-test-1' },
      });
    });

    it('llama a getCurrentUser y pasa el usuario a la acción interna', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);

      let capturedUser: AuthenticatedUser | undefined;
      const wrapped = withAction(async (_input: void, user) => {
        capturedUser = user;
        return 'ok';
      });

      await wrapped();

      expect(getCurrentUser).toHaveBeenCalledTimes(1);
      expect(capturedUser).toEqual(mockUser);
    });
  });

  // ─── No auth ───────────────────────────────────

  describe('cuando no hay usuario autenticado', () => {
    it('retorna { success: false, error: AUTH_REQUIRED }', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(null);

      const wrapped = withAction(async () => 'no debería ejecutarse');

      const result = await wrapped(undefined);

      expect(result).toEqual({
        success: false,
        error: {
          message: 'Unauthorized',
          code: 'AUTH_REQUIRED',
        },
      });
    });

    it('NO ejecuta la acción interna si no hay usuario', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(null);

      const innerAction = vi.fn().mockResolvedValue('nope');
      const wrapped = withAction(innerAction);

      await wrapped(undefined);

      expect(innerAction).not.toHaveBeenCalled();
    });
  });

  // ─── ZodError ──────────────────────────────────

  describe('cuando la acción interna lanza ZodError', () => {
    it('retorna { success: false, error: VALIDATION_ERROR con details }', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);

      const wrapped = withAction(async () => {
        throw makeZodError();
      });

      const result = await wrapped(undefined);

      expect(result.success).toBe(false);
      expect(expectActionFailure(result).error).toBeDefined();
      expect(expectActionFailure(result).error!.code).toBe('VALIDATION_ERROR');
      expect(expectActionFailure(result).error!.message).toBeDefined();
      expect(expectActionFailure(result).error!.details).toBeDefined();
      // Debe contener los field errors de Zod
      expect(expectActionFailure(result).error!.details).toHaveProperty('nombre');
      expect(expectActionFailure(result).error!.details).toHaveProperty('precio');
    });

    it('NO deja propagar el ZodError como excepción', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);

      const wrapped = withAction(async () => {
        throw makeZodError();
      });

      // No debe lanzar excepción
      await expect(wrapped(undefined)).resolves.toBeDefined();
    });
  });

  // ─── PrismaClientKnownRequestError ─────────────

  describe('cuando la acción interna lanza PrismaClientKnownRequestError', () => {
    it('retorna mensaje amigable para error P2002 (unique constraint)', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);

      const wrapped = withAction(async () => {
        throw makePrismaKnownError('P2002', { target: ['nombre'] });
      });

      const result = await wrapped(undefined);

      expect(result.success).toBe(false);
      expect(expectActionFailure(result).error!.code).toBe('P2002');
      expect(expectActionFailure(result).error!.message).toContain('Ya existe');
    });

    it('retorna mensaje amigable para error P2025 (record not found)', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);

      const wrapped = withAction(async () => {
        throw makePrismaKnownError('P2025');
      });

      const result = await wrapped(undefined);

      expect(result.success).toBe(false);
      expect(expectActionFailure(result).error!.code).toBe('P2025');
      expect(expectActionFailure(result).error!.message).toContain('no fue encontrado');
    });

    it('retorna mensaje genérico para códigos desconocidos', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);

      const wrapped = withAction(async () => {
        throw makePrismaKnownError('P9999');
      });

      const result = await wrapped(undefined);

      expect(result.success).toBe(false);
      expect(expectActionFailure(result).error!.code).toBe('P9999');
      expect(expectActionFailure(result).error!.message).toBeDefined();
    });
  });

  // ─── ActionError (errores de negocio) ──────────

  describe('cuando la acción interna lanza ActionError', () => {
    it('propaga mensaje y código aunque el código empiece por P', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);

      const wrapped = withAction(async () => {
        throw new ActionError('El precio no coincide con el vigente', 'PRICE_MISMATCH');
      });

      const result = await wrapped(undefined);

      expect(result.success).toBe(false);
      expect(expectActionFailure(result).error!.code).toBe('PRICE_MISMATCH');
      expect(expectActionFailure(result).error!.message).toBe('El precio no coincide con el vigente');
    });

    it('sigue mapeando errores Prisma reales con código P a mensaje amigable', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);

      const wrapped = withAction(async () => {
        throw makePrismaKnownError('P2002', { target: ['nombre'] });
      });

      const result = await wrapped(undefined);

      expect(result.success).toBe(false);
      expect(expectActionFailure(result).error!.code).toBe('P2002');
      expect(expectActionFailure(result).error!.message).toContain('Ya existe');
    });
  });

  // ─── PrismaClientValidationError ───────────────

  describe('cuando la acción interna lanza PrismaClientValidationError', () => {
    it('retorna error de validación de base de datos con código específico', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);

      // PrismaClientValidationError constructor: (message, clientVersion)
      const wrapped = withAction(async () => {
        throw new Prisma.PrismaClientValidationError(
          'Invalid value for field "precio": expected number, got string',
          '5.0.0' as never
        );
      });

      const result = await wrapped(undefined);

      expect(result.success).toBe(false);
      expect(expectActionFailure(result).error!.code).toBe('PRISMA_VALIDATION_ERROR');
      expect(expectActionFailure(result).error!.message).toContain('validación');
    });
  });

  // ─── Error genérico ────────────────────────────

  describe('cuando la acción interna lanza un error desconocido', () => {
    it('retorna { success: false, error: INTERNAL_ERROR }', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);

      const wrapped = withAction(async () => {
        throw new Error('Algo explotó inesperadamente');
      });

      const result = await wrapped(undefined);

      expect(result.success).toBe(false);
      expect(expectActionFailure(result).error!.code).toBe('INTERNAL_ERROR');
      expect(expectActionFailure(result).error!.message).toBeDefined();
    });

    it('NO expone el mensaje del error original al cliente', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);

      const wrapped = withAction(async () => {
        throw new Error('SECRETO: password=12345');
      });

      const result = await wrapped(undefined);

      expect(expectActionFailure(result).error!.message).not.toContain('SECRETO');
      expect(expectActionFailure(result).error!.message).not.toContain('12345');
    });
  });

  // ─── Reporte a Sentry (solo errores inesperados) ──

  describe('reporte de errores a Sentry', () => {
    it('reporta el error original a Sentry en el fallback INTERNAL_ERROR', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
      process.env.SENTRY_ENABLE_LOGS = 'true';
      const original = new Error('Algo explotó inesperadamente');

      const wrapped = withAction(async () => {
        throw original;
      });
      await wrapped(undefined);

      expect(captureException).toHaveBeenCalledWith(original, {
        tags: { source: 'server-action' },
      });
      expect(logger.info).toHaveBeenCalledTimes(1);
      expect(logger.info).toHaveBeenCalledWith('tcp.operation.failed', {
        runtime: 'server', result: 'failure',
      });
    });

    it('reporta PrismaClientValidationError a Sentry (indica bug de código)', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);
      const original = new Prisma.PrismaClientValidationError(
        'Invalid value for field "precio"',
        '5.0.0' as never
      );

      const wrapped = withAction(async () => {
        throw original;
      });
      await wrapped(undefined);

      expect(captureException).toHaveBeenCalledWith(original, {
        tags: { source: 'server-action' },
      });
    });

    it('NO reporta ZodError a Sentry (validación esperada)', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);

      const wrapped = withAction(async () => {
        throw makeZodError();
      });
      await wrapped(undefined);

      expect(captureException).not.toHaveBeenCalled();
    });

    it('NO reporta ActionError a Sentry (error de negocio controlado)', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);

      const wrapped = withAction(async () => {
        throw new ActionError('El precio no coincide con el vigente', 'PRICE_MISMATCH');
      });
      await wrapped(undefined);

      expect(captureException).not.toHaveBeenCalled();
    });

    it('NO reporta PrismaClientKnownRequestError a Sentry (flujo de negocio mapeado)', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);

      const wrapped = withAction(async () => {
        throw makePrismaKnownError('P2002', { target: ['nombre'] });
      });
      await wrapped(undefined);

      expect(captureException).not.toHaveBeenCalled();
    });

    it('NO reporta PeriodoError a Sentry (error de dominio controlado)', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);

      const wrapped = withAction(async () => {
        throw new PeriodoError('El período está cerrado', 'PERIODO_CERRADO');
      });
      await wrapped(undefined);

      expect(captureException).not.toHaveBeenCalled();
    });
  });

  // ─── Tipos genéricos ───────────────────────────

  describe('con tipado genérico', () => {
    it('preserva el tipo de input y output correctamente', async () => {
      vi.mocked(getCurrentUser).mockResolvedValue(mockUser);

      interface CrearInput {
        nombre: string;
        precio: number;
      }
      interface CrearOutput {
        id: string;
        nombre: string;
      }

      const wrapped = withAction(async (input: CrearInput, _user) => {
        const output: CrearOutput = {
          id: '123',
          nombre: input.nombre,
        };
        return output;
      });

      const result = await wrapped({ nombre: 'Test', precio: 100 });

      if (result.success) {
        // TypeScript debe inferir que data es CrearOutput
        const data: CrearOutput = result.data;
        expect(data.nombre).toBe('Test');
      }
    });
  });
});
