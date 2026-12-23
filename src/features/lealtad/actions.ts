/**
 * @description Server Actions para la gestión de lealtad (puntos, canjes, tiers).
 *
 * Conecta los servicios puros de lealtad con la base de datos Prisma.
 * Todas las mutaciones usan withAction para auth y error handling.
 *
 * @module features/lealtad/actions
 */
'use server';

import { revalidatePath } from 'next/cache';
import { withAction, ActionError } from '@/lib/server-actions';
import { prisma } from '@/lib/prisma';
import { AuditLogService } from '@/lib/services/audit-log-service';
import { requireFeature, requirePermission, requireTenant } from '@/lib/services/tenant-scope';
import { canjePuntosSchema, puntosManualesSchema } from './schemas';
import type { CanjePuntosInput, PuntosManualesInput } from './schemas';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { procesarCanje } from './services/canje-service';
import { crearIdempotenciaKey } from './services/idempotency-service';
import { lockClienteLedger } from './services/lealtad-ledger-service';
import { acumularPuntosPorCompraVenta } from '@/features/ventas/services/lealtad-integration';

/**
 * @description Obtiene el programa de lealtad activo del tenant.
 * @param {void} _input - Sin parámetros.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<object | null>} Programa activo o null si no existe.
 */
export const getProgramaLealtadAction = withAction(
  async (_input: void, user: AuthenticatedUser) => {
    requireFeature(user, 'lealtad-programa', 'gestionar programa de lealtad');
    const tenantId = requireTenant(user);
    return prisma.programaLealtad.findFirst({
      where: { tenantId, activo: true },
      orderBy: { programaId: 'asc' },
      select: { programaId: true, nombre: true, puntosPorPeso: true, puntosMinimos: true, valorCanje: true,
        tiers: { where: { activo: true }, orderBy: { orden: 'asc' },
          select: { tierId: true, nombre: true, orden: true, umbralGasto: true, umbralFrecuencia: true } } },
    });
  },
);

/**
 * @description Obtiene el saldo y tier actual de un cliente en el programa de lealtad.
 * @param {string} clienteId - ID del cliente.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<object>} Saldo, tier, puntos ganados/canjeados.
 */
export const getClienteLealtadAction = withAction(
  async (clienteId: string, user: AuthenticatedUser) => {
    requireFeature(user, 'lealtad-programa', 'consultar lealtad de cliente');
    const tenantId = requireTenant(user);
    if (typeof clienteId !== 'string' || !clienteId.trim()) {
      throw new ActionError('Indica un cliente válido', 'VALIDATION_ERROR');
    }
    clienteId = clienteId.trim();
    const clienteLealtad = await prisma.clienteLealtad.findFirst({
      where: { tenantId, clienteId, cliente: { tenantId }, programa: { tenantId } },
      select: { clienteId: true, saldoPuntos: true, puntosGanados: true, puntosCanjeados: true,
        tierActual: true, programa: { select: { nombre: true, activo: true } } },
    });
    if (!clienteLealtad) throw new ActionError('Cliente no tiene lealtad registrada', 'NOT_FOUND');
    return clienteLealtad;
  },
);

/**
 * @description Obtiene el historial de puntos de un cliente.
 * @param {string} clienteId - ID del cliente.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<object[]>} Historial de movimientos de puntos.
 */
export const getHistorialPuntosAction = withAction(
  async (clienteId: string, user: AuthenticatedUser) => {
    requireFeature(user, 'lealtad-programa', 'consultar historial de puntos');
    const tenantId = requireTenant(user);
    if (typeof clienteId !== 'string' || !clienteId.trim()) {
      throw new ActionError('Indica un cliente válido', 'VALIDATION_ERROR');
    }
    clienteId = clienteId.trim();
    const cliente = await prisma.cliente.findFirst({ where: { tenantId, clienteId }, select: { clienteId: true } });
    if (!cliente) throw new ActionError('Cliente no encontrado', 'NOT_FOUND');
    const movimientos = await prisma.historialPuntos.findMany({
      where: { tenantId, clienteId, programa: { tenantId } },
      orderBy: [{ createdAt: 'desc' }, { historialId: 'desc' }],
      take: 50,
      select: { historialId: true, tipo: true, puntos: true, saldoAcumulado: true, createdAt: true, referenciaId: true },
    });
    // Los ajustes manuales y canjes legacy permiten texto libre: no exponerlo.
    return movimientos.map(({ historialId, tipo, puntos, saldoAcumulado, createdAt, referenciaId }) => ({
      historialId, tipo, puntos, saldoAcumulado, createdAt,
      referenciaId: tipo === 'REVERSO_COMPRA' ? referenciaId : null,
    }));
  },
);

/**
 * @description Canjea puntos de lealtad por un descuento.
 * Verifica saldo, calcula el valor del canje y registra la operación.
 * @param {CanjePuntosInput} input - Cliente, puntos a canjear y referencia.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<object>} Resultado del canje con valor y nuevo saldo.
 */
export const canjePuntosAction = withAction(
  async (input: CanjePuntosInput, user: AuthenticatedUser) => {
    requireFeature(user, 'lealtad-programa', 'canjear puntos de lealtad');
    requirePermission(user, 'operaciones.lealtad.canjear', 'canjear puntos de lealtad');
    const parsed = canjePuntosSchema.parse(input);
    const tenantId = requireTenant(user);

    const resultado = await prisma.$transaction(async (tx) => {
      await lockClienteLedger(tx, tenantId, parsed.clienteId);
      const idemKey = crearIdempotenciaKey('CANJE', parsed.referenciaId);
      const existente = await tx.historialPuntos.findFirst({ where: { tenantId, idempotenciaKey: idemKey } });
      if (existente) {
        if (existente.clienteId !== parsed.clienteId || existente.tipo !== 'CANJE' ||
          existente.referenciaId !== parsed.referenciaId || existente.puntos !== -parsed.puntos) {
          throw new ActionError('Referencia de canje en conflicto', 'LEDGER_CONFLICTO');
        }
        if (existente.canjeValorCentavos == null || existente.canjePuntosRestantes == null) {
          throw new ActionError('Este canje histórico ya fue procesado', 'DUPLICATE');
        }
        return { aprobado: true, valorCanje: existente.canjeValorCentavos,
          nuevoSaldo: existente.saldoAcumulado, puntosRestantes: existente.canjePuntosRestantes };
      }
      // Obtener saldo y programa
      const clienteLealtad = await tx.clienteLealtad.findFirst({
        where: { tenantId, clienteId: parsed.clienteId },
        include: { programa: true },
      });
      if (!clienteLealtad) throw new ActionError('Cliente no tiene lealtad registrada', 'NOT_FOUND');
      if (!clienteLealtad.programa) throw new ActionError('Programa de lealtad no encontrado', 'NOT_FOUND');

      // Procesar canje con reglas puras
      const canjeResult = procesarCanje({
        saldoActual: clienteLealtad.saldoPuntos,
        puntosSolicitados: parsed.puntos,
        puntosMinimos: clienteLealtad.programa.puntosMinimos,
        valorCanje: clienteLealtad.programa.valorCanje,
      });

      if (!canjeResult.aprobado) {
        throw new ActionError(canjeResult.motivo || 'Canje no aprobado', 'CANJE_RECHAZADO');
      }

      // Registrar el movimiento
      if (!Number.isSafeInteger(canjeResult.valorCanje) || canjeResult.valorCanje < 0 || canjeResult.valorCanje > 2147483647) {
        throw new ActionError('Valor de canje fuera del rango permitido', 'LEDGER_CONFLICTO');
      }
      await tx.historialPuntos.create({
        data: {
          tenantId,
          clienteId: parsed.clienteId,
          programaId: clienteLealtad.programaId,
          puntos: -parsed.puntos,
          tipo: 'CANJE',
          referenciaId: parsed.referenciaId,
          saldoAcumulado: canjeResult.nuevoSaldo,
          canjeValorCentavos: canjeResult.valorCanje,
          canjePuntosRestantes: canjeResult.puntosRestantes,
          idempotenciaKey: idemKey,
        },
      });

      // Actualizar saldo
      await tx.clienteLealtad.update({
        where: { clienteId: parsed.clienteId, tenantId },
        data: {
          saldoPuntos: canjeResult.nuevoSaldo,
          puntosCanjeados: { increment: parsed.puntos },
        },
      });

      return canjeResult;
    });

    revalidatePath('/busy/lealtad');
    return resultado;
  },
);

/**
 * @description Agrega o resta puntos manualmente (bonus, cumpleaños, ajuste).
 * @param {PuntosManualesInput} input - Cliente, puntos, tipo y referencia.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<object>} Nuevo saldo después de la operación.
 */
export const addPuntosManualesAction = withAction(
  async (input: PuntosManualesInput, user: AuthenticatedUser) => {
    requireFeature(user, 'lealtad-programa', 'gestionar puntos manualmente');
    requirePermission(user, 'operaciones.lealtad.ajustar', 'gestionar puntos manualmente');
    const parsed = puntosManualesSchema.parse(input);
    const tenantId = requireTenant(user);

    const resultado = await prisma.$transaction(async (tx) => {
      await lockClienteLedger(tx, tenantId, parsed.clienteId);
      const clienteLealtad = await tx.clienteLealtad.findFirst({
        where: { tenantId, clienteId: parsed.clienteId },
      });
      if (!clienteLealtad) throw new ActionError('Cliente no tiene lealtad registrada', 'NOT_FOUND');

      // La operación identifica el ajuste aunque cambien tipo, referencia o cliente.
      const idemKey = crearIdempotenciaKey('AJUSTE_MANUAL', parsed.operacionId);
      const existente = await tx.historialPuntos.findFirst({ where: { tenantId, idempotenciaKey: idemKey } });
      if (existente) throw new ActionError('Esta operación ya fue procesada', 'DUPLICATE');
      if (parsed.referenciaId) {
        const legacy = await tx.historialPuntos.findFirst({ where: {
          tenantId, idempotenciaKey: crearIdempotenciaKey(parsed.tipo, parsed.referenciaId),
        } });
        if (legacy) throw new ActionError('Esta operación ya fue procesada', 'DUPLICATE');
      }

      const nuevoSaldo = clienteLealtad.saldoPuntos + parsed.puntos;
      if (nuevoSaldo < 0 || nuevoSaldo > 2147483647) {
        throw new ActionError('El saldo resultante está fuera del rango permitido', 'INVALID_SALDO');
      }

      await tx.historialPuntos.create({
        data: {
          tenantId,
          clienteId: parsed.clienteId,
          programaId: clienteLealtad.programaId,
          puntos: parsed.puntos,
          tipo: parsed.tipo,
          referenciaId: parsed.referenciaId ?? null,
          saldoAcumulado: nuevoSaldo,
          idempotenciaKey: idemKey,
        },
      });

      await tx.clienteLealtad.update({
        where: { clienteId: parsed.clienteId, tenantId },
        data: {
          saldoPuntos: nuevoSaldo,
          puntosGanados: parsed.puntos > 0 ? { increment: parsed.puntos } : undefined,
        },
      });

      await AuditLogService.logStrict({
        accion: 'UPDATE', entidad: 'LEALTAD_AJUSTE', entidadId: parsed.clienteId, usuarioId: user.userId,
        detalles: { tipo: 'AJUSTE_PUNTOS_LEALTAD', categoria: parsed.tipo, tenantId,
          operacionId: parsed.operacionId, motivo: parsed.motivo, puntos: parsed.puntos,
          saldoAnterior: clienteLealtad.saldoPuntos, saldoNuevo: nuevoSaldo },
      }, tx);

      return { nuevoSaldo, puntos: parsed.puntos, tipo: parsed.tipo };
    });

    revalidatePath('/busy/lealtad');
    return resultado;
  },
);

/**
 * @description Registra los puntos acumulados por una compra (se llama desde la transacción de ventas).
 * Delega en `acumularPuntosPorCompraVenta` para evitar duplicación de lógica.
 * @param {object} input - Datos de la compra.
 * @param {string} input.clienteId - ID del cliente.
 * @param {string} input.ventaId - ID de la venta (clave de idempotencia).
 * @param {number} input.totalCompra - Total de la compra en centavos.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<object>} Puntos acumulados y motivo.
 */
export const acumularPuntosPorCompraAction = withAction(
  async (input: { clienteId: string; ventaId: string; totalCompra: number }, user: AuthenticatedUser) => {
    requireFeature(user, 'lealtad-programa', 'acumular puntos por compra');
    requirePermission(user, 'ventas.venta.registrar', 'registrar ventas');
    const tenantId = requireTenant(user);
    const { clienteId, ventaId } = input;
    // El total se obtiene de la venta persistida; no se acepta desde el cliente.
    return acumularPuntosPorCompraVenta({ clienteId, ventaId, totalCompra: 0, tenantId });
  },
);
