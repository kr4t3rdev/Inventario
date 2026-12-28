import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { AccountingReconciliationService } from '@/features/contabilidad/services/accounting-reconciliation-service';
import { Prisma } from '@/generated/prisma/client';
import { errorResponse, successResponse } from '@/lib/api-response';
import { authenticateUser } from '@/lib/auth-middleware';
import { runWithTenantContext } from '@/lib/db/tenant-context';
import { prisma } from '@/lib/prisma';
import { ActionError } from '@/lib/server-actions';
import { requireFeature, requirePermission } from '@/lib/services/tenant-scope';

export const dynamic = 'force-dynamic';
const id = z.string().trim().min(1).max(150);
const amount = z.number().positive().max(999_999_999_999.99)
  .refine(value => new Prisma.Decimal(value).decimalPlaces() <= 2);
const payment = z.object({
  id, ventaId: id, cuentaId: id, tipoPagoId: id, saldo: amount, monto: amount,
  medio: z.enum(['EFECTIVO', 'TARJETA', 'TRANSFERENCIA']),
  referencia: z.string().trim().max(120), confirmado: z.literal(true),
  fecha: z.string().datetime(),
}).strict().refine(p => p.monto <= p.saldo &&
  (p.medio === 'EFECTIVO' ? !p.referencia : !!p.referencia));

/**
 * @description Descarga saldos con recibos consistentes o registra un cobro autorizado.
 * @param {NextRequest} request - Solicitud móvil.
 * @returns {Promise<Response>} Cartera en CUP o identificador de conciliación.
 */
async function collections(request: NextRequest): Promise<Response> {
  const auth = await authenticateUser(request);
  if ('status' in auth) return auth;
  const { tenantId, userId } = auth.user;
  if (!tenantId) return errorResponse('Empresa no identificada', 403, 'TENANT_REQUIRED');
  const prefix = `ios-cxc:${userId}:`;
  try {
    requirePermission(auth.user, 'financiero.conciliaciones.gestionar', 'registrar cobros');
    requireFeature(auth.user, 'contabilidad', 'registrar cobros');
    requireFeature(auth.user, 'cuentas-cobrar', 'consultar facturas pendientes');
    if (request.method === 'POST') {
      const key = z.string().uuid().parse(request.headers.get('Idempotency-Key')).toLowerCase();
      const p = payment.parse(await request.json().catch(() => null));
      const row = await runWithTenantContext(tenantId, () =>
        AccountingReconciliationService.reconcileSale({
          user: auth.user, collection: { id: p.id, saldo: p.saldo, medio: p.medio },
          input: {
            ventaId: p.ventaId, cuentaId: p.cuentaId, tipoPagoId: p.tipoPagoId, monto: p.monto,
            moneda: 'CUP', fechaReconciliacion: p.fecha, idempotencyKey: prefix + key,
            observaciones: `Cobro móvil ${p.medio} ${p.referencia}`.trim(),
          },
        }));
      return successResponse({ id: row.reconciliacionId });
    }
    const snapshot = await runWithTenantContext(tenantId, () => prisma.$transaction(async tx => {
      const pending = await tx.cuentaPorCobrar.findMany({
        where: {
          tenantId, estado: { in: ['PENDIENTE', 'PARCIAL'] }, cliente: { tenantId },
          OR: [{ monedaOriginal: null }, { monedaOriginal: 'CUP' }],
          factura: { tenantId, estado: { in: ['PENDIENTE', 'VENCIDA'] },
            venta: { tenantId, deletedAt: null, estado: { in: ['ENTREGADA', 'FACTURADA'] } } },
        },
        select: {
          id: true, montoPagado: true, montoDeuda: true, cliente: { select: { nombre: true } },
          factura: { select: { numeroFactura: true, ventaId: true } },
        },
        orderBy: { createdAt: 'asc' },
      });
      const items = pending.flatMap(c => {
        const saldo = c.montoDeuda.minus(c.montoPagado).toNumber();
        if (!c.factura?.ventaId || !amount.safeParse(saldo).success) return [];
        return [{ id: c.id, ventaId: c.factura.ventaId, numero: c.factura.numeroFactura,
          cliente: c.cliente.nombre, saldo }];
      });
      const accounts = await tx.cuentaBancaria.findMany({
        where: { tenantId, isActive: true, moneda: 'CUP' },
        select: { cuentaId: true, nombreCuenta: true, nombreBanco: true, tipoCuenta: true },
      });
      const types = await tx.tipoPago.findMany({
        where: { tenantId, isActive: true, cuentaDefecto: { in: accounts.map(a => a.cuentaId) } },
        select: { tipoId: true, nombre: true, cuentaDefecto: true },
      });
      const methods = types.flatMap(t => {
        const a = accounts.find(a => a.cuentaId === t.cuentaDefecto);
        const medio = t.nombre.trim().toUpperCase();
        if (!a || !(medio === 'EFECTIVO' ? a.tipoCuenta === 'EFECTIVO' :
          ['TARJETA', 'TRANSFERENCIA'].includes(medio) &&
          ['CORRIENTE', 'AHORROS'].includes(a.tipoCuenta))) return [];
        return [{ id: t.tipoId, cuentaId: a.cuentaId, medio, nombre: a.nombreCuenta || a.nombreBanco }];
      });
      const receipts = await tx.reconciliacionVenta.findMany({
        where: { tenantId, reconciliadoPor: userId, idempotencyKey: { startsWith: prefix },
          ventaId: { in: items.map(i => i.ventaId) } },
        select: { idempotencyKey: true },
      });
      const applied = receipts.flatMap(r => {
        const key = z.string().uuid().safeParse(r.idempotencyKey?.slice(prefix.length));
        return key.success ? [key.data] : [];
      });
      return { items, methods, applied };
    }, { isolationLevel: 'RepeatableRead' }));
    return successResponse(snapshot);
  } catch (error) {
    if (error instanceof z.ZodError) {
      return errorResponse('Revisa el importe y la referencia.', 422, 'VALIDATION_ERROR');
    }
    if (error instanceof ActionError) {
      const status = ['FORBIDDEN', 'FEATURE_NOT_AVAILABLE'].includes(error.code) ? 403 :
        error.code === 'IDEMPOTENCIA_CONFLICTO' ? 409 : 422;
      return errorResponse(error.message, status, error.code);
    }
    console.error('[collections] Error de cobro', error);
    return errorResponse('No se pudo verificar el cobro.', 500, 'INTERNAL_ERROR');
  }
}

export { collections as GET, collections as POST };
