import { ActionError } from '@/lib/server-actions';
import { z } from 'zod';
import { authenticateUser } from '@/lib/auth-middleware';
import { errorResponse, successResponse } from '@/lib/api-response';
import { AccountingOperationsReadService } from '@/features/contabilidad/services/accounting-operations-read-service';
import { requireFeature } from '@/lib/services/tenant-scope';
import { AccountingOperationsMutationService } from '@/features/contabilidad/services/accounting-operations-mutation-service';
import { validarEscrituraPeriodo } from '@/lib/services/validate-period-write';

export const dynamic = 'force-dynamic';

function parsePositiveInt(value: string | null, fallback: number): number {
  const parsed = Number.parseInt(value || '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function mapActionErrorStatus(code: string): number {
  switch (code) {
    case 'NOT_FOUND':
    case 'CUENTA_NO_ENCONTRADA':
      return 404;
    case 'FORBIDDEN':
    case 'FEATURE_NOT_AVAILABLE':
    case 'TENANT_REQUIRED':
      return 403;
    case 'VALIDATION_ERROR':
    case 'CUENTA_INACTIVA':
      return 400;
    case 'IDEMPOTENCY_CONFLICT':
      return 409;
    default:
      return 400;
  }
}

export async function GET(request: Request) {
  const authResult = await authenticateUser(request as never);
  if ('status' in authResult) {
    return authResult as Response;
  }

  const tenantId = authResult.user.tenantId;
  if (!tenantId) {
    return errorResponse('Tenant no identificado', 403, 'TENANT_REQUIRED');
  }

  try {
    requireFeature(authResult.user, 'ajustes-bancarios', 'consultar ajustes bancarios');
    const { searchParams } = new URL(request.url);
    const result = await AccountingOperationsReadService.getBankAdjustments({
      tenantId,
      cuentaId: searchParams.get('cuentaId') || 'all',
      tipo: searchParams.get('tipo'),
      fechaInicio: searchParams.get('fechaInicio'),
      fechaFin: searchParams.get('fechaFin'),
      page: parsePositiveInt(searchParams.get('page'), 1),
      limit: parsePositiveInt(searchParams.get('limit'), 50),
    });

    return successResponse({
      items: result.ajustes,
      cuentaBancaria: result.cuentaBancaria,
      pagination: result.pagination,
    });
  } catch (error) {
    if (error instanceof ActionError) return errorResponse(error.message, mapActionErrorStatus(error.code), error.code);
    console.error('Error en mobile accounting bank adjustments route:', error);
    return errorResponse('Error interno del servidor', 500, 'INTERNAL_ERROR');
  }
}

export async function POST(request: Request) {
  const authResult = await authenticateUser(request as never);
  if ('status' in authResult) {
    return authResult as Response;
  }

  try {
    const body = await request.json();
    const headerKey = request.headers.get('Idempotency-Key') ?? undefined;
    if (body?.idempotencyKey != null && headerKey && body.idempotencyKey !== headerKey) {
      return errorResponse('Claves de idempotencia contradictorias', 400, 'VALIDATION_ERROR');
    }
    const idempotencyKey = body?.idempotencyKey ?? headerKey;
    const input = idempotencyKey ? { ...body, idempotencyKey } : body;
    const existingReplay = await AccountingOperationsMutationService.findBankAdjustmentReplay({
      input,
      user: authResult.user,
    });
    if (existingReplay) return successResponse(existingReplay);

    const fechaOperacion = input.fechaOperacion == null ? new Date() : z.coerce.date().parse(input.fechaOperacion);
    const validacionPeriodo = await validarEscrituraPeriodo({
      fecha: fechaOperacion,
      tenantId: authResult.user.tenantId ?? '',
      tipoOperacion: 'ajuste_bancario',
      actor: authResult.user.userId,
    });

    if (!validacionPeriodo.permitido) {
      if (idempotencyKey) {
        const replayAfterGate = await AccountingOperationsMutationService.findBankAdjustmentReplay({
          input,
          user: authResult.user,
        });
        if (replayAfterGate) return successResponse(replayAfterGate);
      }
      return errorResponse(
        validacionPeriodo.error?.message ?? 'Período contable cerrado',
        400,
        validacionPeriodo.error?.code ?? 'PERIODO_CERRADO',
      );
    }

    const result = await AccountingOperationsMutationService.createBankAdjustment({
      input,
      user: authResult.user,
    });
    return successResponse(result);
  } catch (error) {
    if (error instanceof z.ZodError) {
      return errorResponse('Los datos del ajuste bancario no son válidos', 400, 'VALIDATION_ERROR');
    }
    if (error instanceof ActionError) {
      return errorResponse(error.message, mapActionErrorStatus(error.code), error.code);
    }
    console.error('Error en mobile accounting bank adjustments route:', error);
    return errorResponse('Error interno del servidor', 500, 'INTERNAL_ERROR');
  }
}
