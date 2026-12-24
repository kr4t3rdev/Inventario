'use server';

import { randomUUID } from 'crypto';

import { revalidatePath } from 'next/cache';

import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { prisma } from '@/lib/prisma';
import { withAction, ActionError } from '@/lib/server-actions';
import { AuditLogService } from '@/lib/services/audit-log-service';
import { canManageAccountingPolicy } from '@/lib/auth/accounting-policy-capabilities';
import { requireFeature, requireTenant } from '@/lib/services/tenant-scope';
import {
  provisionTenantAccountingPolicy,
  TenantAccountingPolicyError,
} from '@/features/contabilidad/services/tenant-accounting-policy-service';

import { CurrencyConversionService } from '@/lib/services/currency-conversion-service';

import {
  exchangeRateProvider,
} from './services/exchange-rate-provider';
import { ExchangeRateReadService } from './services/exchange-rate-read-service';
import { ExchangeServiceError } from './services/exchange-types';

const exchangeReadService = new ExchangeRateReadService(exchangeRateProvider);

function requireMultiCurrency(user: AuthenticatedUser, action: string): void {
  requireFeature(user, 'multi-moneda', action);
}

function requireGlobalCatalogAdmin(user: AuthenticatedUser): void {
  if (user.role !== 'admin') {
    throw new ActionError('Solo administración global puede gestionar el catálogo de monedas y tasas', 'FORBIDDEN');
  }
}

function mapExchangeError(error: unknown): never {
  if (error instanceof ExchangeServiceError) {
    throw new ActionError(error.message, error.code);
  }

  throw error instanceof Error ? error : new Error('Error de exchange');
}

export const getMonedasAction = withAction(async (_input: void, user: AuthenticatedUser) => {
  return exchangeReadService.getMonedas();
});

export const getTasasActualesAction = withAction(async (_input: void, user: AuthenticatedUser) => {
  return exchangeReadService.getCurrentRates();
});

export const convertMoneyAction = withAction(
  async (
    input: { monto: number; monedaOrigen: string; monedaDestino: string; referenciaId?: string },
    user: AuthenticatedUser,
  ) => {
    requireMultiCurrency(user, 'usar exchange');

    try {
      const quote = await CurrencyConversionService.quoteConversion(input, exchangeRateProvider);
      const referenciaId = input.referenciaId ?? `exchange:${randomUUID()}`;

      await prisma.transaccionMoneda.create({
        data: {
          tenantId: user.tenantId,
          tipoTransaccion: 'exchange',
          referenciaId,
          monedaId: quote.monedaOrigen,
          montoOriginal: quote.montoOriginal,
          tasaCambio: quote.tasaAplicada,
          montoConvertido: quote.montoConvertido,
        },
      });

      await AuditLogService.log({
        accion: 'CREATE',
        entidad: 'ESCENARIO_EXCHANGE',
        entidadId: referenciaId,
        usuarioId: user.userId,
        detalles: {
          monedaOrigen: quote.monedaOrigen,
          monedaDestino: quote.monedaDestino,
          ruta: quote.ruta,
          tasaAplicada: quote.tasaAplicada,
          montoOriginal: quote.montoOriginal,
          montoConvertido: quote.montoConvertido,
        },
      });

      revalidatePath('/busy/contabilidad/exchange');

      return {
        ...quote,
        montoConvertido: quote.montoConvertido,
        tasaUsada: quote.tasaAplicada,
        referenciaId,
      };
    } catch (error) {
      mapExchangeError(error);
    }
  },
);

export const createMonedaAction = withAction(
  async (
    input: { codigo: string; nombre: string; simbolo: string; esPrincipal?: boolean },
    user: AuthenticatedUser,
  ) => {
    requireGlobalCatalogAdmin(user);
    const existing = await prisma.moneda.findUnique({ where: { codigo: input.codigo.toUpperCase() } });
    if (existing) {
      throw new ActionError('Ya existe una moneda con ese código', 'DUPLICATE');
    }

    if (input.esPrincipal) {
      await prisma.moneda.updateMany({ where: { esPrincipal: true }, data: { esPrincipal: false } });
    }

    const moneda = await prisma.moneda.create({
      data: {
        codigo: input.codigo.toUpperCase(),
        nombre: input.nombre,
        simbolo: input.simbolo,
        esPrincipal: input.esPrincipal ?? false,
        isActive: true,
      },
    });

    await AuditLogService.log({
      accion: 'CREATE',
      entidad: 'MONEDA',
      entidadId: moneda.codigo,
      usuarioId: user.userId,
      detalles: { codigo: moneda.codigo, nombre: moneda.nombre, simbolo: moneda.simbolo },
    });

    revalidatePath('/busy/contabilidad/exchange');
    return moneda;
  },
);

export const updateMonedaAction = withAction(
  async (
    input: { codigo: string; nombre?: string; simbolo?: string; esPrincipal?: boolean; isActive?: boolean },
    user: AuthenticatedUser,
  ) => {
    requireGlobalCatalogAdmin(user);
    const { codigo, ...data } = input;
    const existing = await prisma.moneda.findUnique({ where: { codigo } });
    if (!existing) {
      throw new ActionError('Moneda no encontrada', 'NOT_FOUND');
    }

    if (data.esPrincipal) {
      await prisma.moneda.updateMany({
        where: { codigo: { not: codigo }, esPrincipal: true },
        data: { esPrincipal: false },
      });
    }

    const moneda = await prisma.moneda.update({ where: { codigo }, data });

    await AuditLogService.log({
      accion: 'UPDATE',
      entidad: 'MONEDA',
      entidadId: codigo,
      usuarioId: user.userId,
      detalles: { cambios: data },
    });

    revalidatePath('/busy/contabilidad/exchange');
    return moneda;
  },
);

/**
 * @description Cambia la moneda principal (política contable) del tenant desde
 * el exchange. Solo planes con el feature `moneda-principal-cambio`
 * (Empresarial); el servicio de política bloquea el cambio si la empresa ya
 * tiene movimientos contables (FUNCTIONAL_CURRENCY_IMMUTABLE) y no se abre
 * ningún proceso de revisión: sin historial, sin cambio.
 * @param {{ codigo: string }} input - Código de la moneda principal destino.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<unknown>} Resultado del provisioning o ActionError tipada.
 */
export const cambiarMonedaPrincipalAction = withAction(
  async (input: { codigo: string }, user: AuthenticatedUser) => {
    requireFeature(user, 'moneda-principal-cambio', 'cambiar la moneda principal');
    const tenantId = requireTenant(user);
    if (!await canManageAccountingPolicy(user.userId, tenantId)) {
      throw new ActionError(
        'No tienes permisos para cambiar la moneda principal de esta empresa',
        'FORBIDDEN',
      );
    }

    const codigo = typeof input?.codigo === 'string' ? input.codigo.trim().toUpperCase() : '';
    const moneda = codigo
      ? await prisma.moneda.findUnique({ where: { codigo } })
      : null;
    if (!moneda?.isActive) {
      throw new ActionError(
        'La moneda seleccionada no está activa',
        'FUNCTIONAL_CURRENCY_NOT_AVAILABLE',
      );
    }

    try {
      const result = await provisionTenantAccountingPolicy({
        tenantId,
        functionalCurrencyCode: moneda.codigo,
        actorUserId: user.userId,
        origin: 'TENANT_UI',
        allowCurrencyChange: true,
        reason: 'Cambio de moneda principal solicitado desde el exchange contable',
        correlationId: `exchange-${randomUUID()}`,
      });
      if (!['UPDATED', 'CREATED', 'NO_OP'].includes(result.result)) {
        throw new ActionError(
          'La moneda principal solo puede cambiarse en empresas sin movimientos contables',
          'ACCOUNTING_POLICY_BLOCKED',
        );
      }
      revalidatePath('/busy/contabilidad/exchange');
      return result;
    } catch (error) {
      if (
        error instanceof TenantAccountingPolicyError &&
        error.code === 'FUNCTIONAL_CURRENCY_IMMUTABLE'
      ) {
        throw new ActionError(error.message, 'FUNCTIONAL_CURRENCY_IMMUTABLE');
      }
      throw error;
    }
  },
);

/**
 * @description Registra una tasa contra la moneda principal usando el contrato compartido de exchange.
 * @param {{ monedaOrigenId: string; monedaDestino: string; tasa: number }} input - Datos de la tasa.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<unknown>} Resultado de la creación o una ActionError tipada.
 */
export const updateTasaCambioAction = withAction(
  async (
    input: { monedaOrigenId: string; monedaDestino: string; tasa: number },
    user: AuthenticatedUser,
  ) => {
    requireGlobalCatalogAdmin(user);

    const monedaOrigen = await exchangeRateProvider.getCurrency(input.monedaOrigenId);
    if (!monedaOrigen) {
      throw new ActionError('Moneda origen no encontrada', 'SOURCE_CURRENCY_NOT_FOUND');
    }

    if (!monedaOrigen.isActive) {
      throw new ActionError('La moneda origen no está activa', 'SOURCE_CURRENCY_INACTIVE');
    }

    const monedaDestino = await exchangeRateProvider.getCurrency(input.monedaDestino);
    if (!monedaDestino) {
      throw new ActionError('Moneda destino no encontrada', 'TARGET_CURRENCY_NOT_FOUND');
    }

    if (!monedaDestino.isActive) {
      throw new ActionError('La moneda destino no está activa', 'TARGET_CURRENCY_INACTIVE');
    }

    const tasaExistente = await exchangeRateProvider.getLatestRate(input.monedaOrigenId, input.monedaDestino);

    if (tasaExistente && tasaExistente.tasa === input.tasa) {
      return tasaExistente;
    }

    const nueva = await exchangeRateProvider.createRate({
      monedaOrigenId: input.monedaOrigenId,
      monedaDestino: input.monedaDestino,
      tasa: input.tasa,
    });

    await AuditLogService.log({
      accion: 'CREATE',
      entidad: 'TASA_CAMBIO',
      entidadId: nueva.tasaId,
      usuarioId: user.userId,
      detalles: {
        monedaOrigenId: input.monedaOrigenId,
        monedaDestino: input.monedaDestino,
        tasa: input.tasa,
      },
    });

    revalidatePath('/busy/contabilidad/exchange');
    return nueva;
  },
);

export const getHistorialTasasAction = withAction(
  async (
    params: {
      monedaOrigen?: string;
      fechaDesde?: string;
      fechaHasta?: string;
      busqueda?: string;
      pagina?: number;
      limite?: number;
    } = {},
    user: AuthenticatedUser,
  ) => {
    requireMultiCurrency(user, 'consultar historial de tasas de cambio');

    return exchangeReadService.getHistorialTasas({
      monedaOrigen: params.monedaOrigen,
      fechaDesde: params.fechaDesde,
      fechaHasta: params.fechaHasta,
      busqueda: params.busqueda,
      pagina: params.pagina,
      limite: params.limite,
    });
  },
);
