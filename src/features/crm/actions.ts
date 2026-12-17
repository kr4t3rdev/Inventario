/**
 * @description Server Actions para CRM: segmentación y deduplicación.
 *
 * @module features/crm/actions
 */
'use server';

import { revalidatePath } from 'next/cache';
import { withAction, ActionError } from '@/lib/server-actions';
import { prisma } from '@/lib/prisma';
import { hasFeature, requireFeature, requirePermission, requireTenant } from '@/lib/services/tenant-scope';
import { Prisma } from '@/generated/prisma';
import { AuditLogService } from '@/lib/services/audit-log-service';
import { clienteCdpSchema, type ClienteCdpInput } from './schemas';
import { diffConsentimientos } from './services/cdp-perfil-service';
import { acquireAccountingTenantLock } from '@/features/contabilidad/services/accounting-tenant-lock-service';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { cumpleSegmento, normalizarClienteParaSegmento } from './services/segmento-engine';
import { encontrarDuplicados } from './services/deduplication-service';

// ─── Segmentos ─────────────────────────────────────────────────────────

/**
 * @description Busca clientes por nombre para los selectores de CRM.
 * @param {string} input - Texto de búsqueda entre 2 y 100 caracteres.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<object[]>} Hasta 20 identificadores y nombres del tenant.
 */
export const buscarClientesSelectorAction = withAction(async (input: string, user: AuthenticatedUser) => {
  const tenantId = requireTenant(user);
  if (!hasFeature(user, 'crm-segmentacion') && !hasFeature(user, 'crm-cdp')) {
    throw new ActionError('La función CRM no está disponible', 'FEATURE_NOT_AVAILABLE');
  }
  const texto = typeof input === 'string' ? input.trim() : '';
  if (texto.length < 2 || texto.length > 100) {
    throw new ActionError('Ingresa entre 2 y 100 caracteres', 'VALIDATION_ERROR');
  }
  return prisma.cliente.findMany({
    where: { tenantId, nombre: { contains: texto, mode: 'insensitive' } },
    select: { clienteId: true, nombre: true },
    orderBy: [{ nombre: 'asc' }, { clienteId: 'asc' }],
    take: 20,
  });
});

/**
 * @description Obtiene todos los segmentos de un tenant.
 * @param {void} _input - Sin parámetros.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<object[]>} Lista de segmentos.
 */
export const getSegmentosAction = withAction(
  async (_input: void, user: AuthenticatedUser) => {
    requireFeature(user, 'crm-segmentacion', 'consultar segmentos');
    const tenantId = requireTenant(user);
    return prisma.segmentoCliente.findMany({
      where: { tenantId },
      orderBy: { nombre: 'asc' },
    });
  },
);

/**
 * @description Crea un nuevo segmento de clientes.
 * @param {object} input - Datos del segmento.
 * @param {string} input.nombre - Nombre del segmento.
 * @param {string} input.tipo - Tipo: MANUAL, AUTOMATICO, RFM.
 * @param {object} input.reglas - Reglas JSON del segmento.
 * @param {string} [input.descripcion] - Descripción opcional.
 * @param {string} [input.color] - Color para UI.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<object>} Segmento creado.
 */
export const createSegmentoAction = withAction(
  async (
    input: {
      nombre: string;
      tipo: 'MANUAL' | 'AUTOMATICO' | 'RFM';
      reglas: Record<string, unknown>;
      descripcion?: string;
      color?: string;
    },
    user: AuthenticatedUser,
  ) => {
    requireFeature(user, 'crm-segmentacion', 'crear segmentos');
    requirePermission(user, 'operaciones.clientes.gestionar', 'crear segmentos');
    const tenantId = requireTenant(user);

    const segmento = await prisma.segmentoCliente.create({
      data: {
        tenantId,
        nombre: input.nombre,
        tipo: input.tipo,
        reglas: input.reglas as any,
        descripcion: input.descripcion ?? null,
        color: input.color ?? null,
      },
    });

    revalidatePath('/busy/crm');
    return segmento;
  },
);

/**
 * @description Asigna un segmento a un cliente manualmente.
 * @param {object} input - IDs del cliente y segmento.
 * @param {string} input.clienteId - ID del cliente.
 * @param {string} input.segmentoId - ID del segmento.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<object>} Asignación creada.
 */
export const asignarSegmentoAction = withAction(
  async (input: { clienteId: string; segmentoId: string }, user: AuthenticatedUser) => {
    requireFeature(user, 'crm-segmentacion', 'asignar segmentos');
    requirePermission(user, 'operaciones.clientes.gestionar', 'asignar segmentos');
    const tenantId = requireTenant(user);

    // Verificar que el segmento pertenece al tenant
    const segmento = await prisma.segmentoCliente.findFirst({
      where: { segmentoId: input.segmentoId, tenantId },
    });
    if (!segmento) throw new ActionError('Segmento no encontrado', 'NOT_FOUND');

    // Verificar que el cliente pertenece al tenant
    const cliente = await prisma.cliente.findFirst({
      where: { clienteId: input.clienteId, tenantId },
    });
    if (!cliente) throw new ActionError('Cliente no encontrado', 'NOT_FOUND');

    const asignacion = await prisma.clienteSegmento.create({
      data: {
        tenantId,
        clienteId: input.clienteId,
        segmentoId: input.segmentoId,
        asignadoPor: 'MANUAL',
      },
    });

    revalidatePath('/busy/crm');
    return asignacion;
  },
);

/**
 * @description Ejecuta la segmentación automática: evalúa todos los clientes
 * contra los segmentos automáticos y actualiza las asignaciones.
 * @param {void} _input - Sin parámetros.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<object>} Resumen de la ejecución.
 */
export const ejecutarSegmentacionAutoAction = withAction(
  async (_input: void, user: AuthenticatedUser) => {
    requireFeature(user, 'crm-segmentacion', 'ejecutar segmentación automática');
    requirePermission(user, 'operaciones.clientes.gestionar', 'ejecutar segmentación automática');
    const tenantId = requireTenant(user);

    // Obtener segmentos automáticos
    const segmentosAuto = await prisma.segmentoCliente.findMany({
      where: { tenantId, tipo: { in: ['AUTOMATICO', 'RFM'] }, activo: true },
    });

    // Obtener todos los clientes del tenant con campos CDP
    const clientes = await prisma.cliente.findMany({
      where: { tenantId },
      select: {
        clienteId: true,
        ultimaCompra: true,
        cantidadCompras: true,
        totalComprado: true,
        tags: true,
        canalPreferido: true,
        segmento: true,
        metadata: true,
      },
    });

    let asignados = 0;
    let removidos = 0;

    for (const segmento of segmentosAuto) {
      const reglas = segmento.reglas as Record<string, unknown> | null;
      if (!reglas) continue;

      for (const cliente of clientes) {
        const datos = normalizarClienteParaSegmento(cliente as any);
        const cumple = cumpleSegmento(reglas, datos);

        const asignacionExistente = await prisma.clienteSegmento.findFirst({
          where: {
            tenantId,
            clienteId: cliente.clienteId,
            segmentoId: segmento.segmentoId,
          },
        });

        if (cumple && !asignacionExistente) {
          await prisma.clienteSegmento.create({
            data: {
              tenantId,
              clienteId: cliente.clienteId,
              segmentoId: segmento.segmentoId,
              asignadoPor: 'AUTO',
            },
          });
          asignados++;
        } else if (!cumple && asignacionExistente && asignacionExistente.asignadoPor === 'AUTO') {
          await prisma.clienteSegmento.delete({
            where: { id: asignacionExistente.id },
          });
          removidos++;
        }
      }
    }

    // Actualizar clientesCount
    for (const segmento of segmentosAuto) {
      const count = await prisma.clienteSegmento.count({
        where: { tenantId, segmentoId: segmento.segmentoId },
      });
      await prisma.segmentoCliente.update({
        where: { segmentoId: segmento.segmentoId },
        data: { clientesCount: count },
      });
    }

    revalidatePath('/busy/crm');
    return { asignados, removidos, segmentosProcesados: segmentosAuto.length, clientesProcesados: clientes.length };
  },
);

/**
 * @description Obtiene los segmentos asignados a un cliente.
 * @param {string} clienteId - ID del cliente.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<object[]>} Segmentos con detalles.
 */
export const getSegmentosDeClienteAction = withAction(
  async (clienteId: string, user: AuthenticatedUser) => {
    requireFeature(user, 'crm-segmentacion', 'consultar segmentos de cliente');
    const tenantId = requireTenant(user);
    if (typeof clienteId !== 'string' || !clienteId.trim()) {
      throw new ActionError('Indica un cliente válido', 'VALIDATION_ERROR');
    }
    clienteId = clienteId.trim();

    return prisma.clienteSegmento.findMany({
      where: { tenantId, clienteId, cliente: { tenantId }, segmento: { tenantId } },
      select: { id: true, segmento: { select: { nombre: true } } },
    });
  },
);

// ─── Deduplicación ─────────────────────────────────────────────────────

/**
 * @description Busca clientes duplicados potenciales en el tenant.
 * @param {void} _input - Sin parámetros.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<object[]>} Pares de clientes duplicados.
 */
export const buscarDuplicadosAction = withAction(
  async (_input: void, user: AuthenticatedUser) => {
    requireFeature(user, 'crm-cdp', 'buscar duplicados');
    const tenantId = requireTenant(user);

    const clientes = await prisma.cliente.findMany({
      where: { tenantId },
      select: {
        clienteId: true,
        nombre: true,
        email: true,
        telefono: true,
        direccion: true,
        taxIdCliente: true,
      },
    });

    const duplicados = encontrarDuplicados(clientes, {
      email: true,
      telefono: true,
      nombre: true,
      taxId: true,
    });

    return duplicados.map((d) => ({
      clienteA: { clienteId: d.clienteA.clienteId, nombre: d.clienteA.nombre },
      clienteB: { clienteId: d.clienteB.clienteId, nombre: d.clienteB.nombre },
      criteriosMatch: d.criteriosMatch,
      similitud: d.similitud,
    }));
  },
);

/**
 * @description Fusiona dos clientes duplicados. El cliente principal
 * mantiene su ID; el secundario se elimina y sus relaciones se
 * reasignan al principal.
 * @param {object} input - IDs de los clientes a fusionar.
 * @param {string} input.clientePrincipal - ID del cliente que se mantiene.
 * @param {string} input.clienteSecundario - ID del cliente que se elimina.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<object>} Resultado de la fusión.
 */
export const fusionarClientesAction = withAction(
  async (
    input: { clientePrincipal: string; clienteSecundario: string },
    user: AuthenticatedUser,
  ) => {
    requireFeature(user, 'crm-cdp', 'fusionar clientes duplicados');
    requirePermission(user, 'operaciones.clientes.gestionar', 'fusionar clientes duplicados');
    const tenantId = requireTenant(user);
    if (
      typeof input?.clientePrincipal !== 'string' || !input.clientePrincipal.trim() ||
      typeof input?.clienteSecundario !== 'string' || !input.clienteSecundario.trim() ||
      input.clientePrincipal.trim() === input.clienteSecundario.trim()
    ) {
      throw new ActionError('Indica dos clientes válidos y distintos para fusionar', 'VALIDATION_ERROR');
    }

    await prisma.$transaction(async (tx) => {
      await acquireAccountingTenantLock(tx, tenantId);
      // Verificar ambos clientes existen y pertenecen al tenant
      const principal = await tx.cliente.findFirst({
        where: { clienteId: input.clientePrincipal, tenantId },
      });
      const secundario = await tx.cliente.findFirst({
        where: { clienteId: input.clienteSecundario, tenantId },
      });

      if (!principal) throw new ActionError('Cliente principal no encontrado', 'NOT_FOUND');
      if (!secundario) throw new ActionError('Cliente secundario no encontrado', 'NOT_FOUND');

      const cuentaInicial = await tx.cuentaPorCobrar.findFirst({
        where: {
          tenantId, clienteId: { in: [input.clientePrincipal, input.clienteSecundario] },
          OR: [{ inicializacionId: { not: null } }, { tipoCuenta: 'APERTURA_EXTERNA' }],
        },
        select: { id: true },
      });
      if (cuentaInicial) {
        throw new ActionError(
          'No se pueden fusionar clientes vinculados a una cuenta inicial hasta coordinar su evidencia contable',
          'INITIAL_RECEIVABLE_MERGE_BLOCKED',
        );
      }

      // Hasta definir una reconciliación de historiales, no reasignar evidencia CRM.
      // FOR UPDATE serializa las referencias FK que podrían borrarse en cascada.
      for (const clienteId of [input.clientePrincipal, input.clienteSecundario].sort()) {
        const locked = await tx.$queryRaw<Array<{ clienteId: string }>>`
          SELECT "clienteId" FROM "Cliente" WHERE "clienteId" = ${clienteId} AND "tenantId" = ${tenantId} FOR UPDATE`;
        if (locked.length !== 1) throw new ActionError('Cliente no encontrado', 'NOT_FOUND');
      }
      const clienteId = input.clienteSecundario;
      const evidenciaCrm = await tx.cliente.findFirst({
        where: {
          tenantId, clienteId,
          OR: [
            { Venta: { some: { tenantId } } }, { lealtad: { isNot: null } },
            // La FK apunta al cliente por ID: también proteger referencias históricas sin scope coherente.
            { ventasServicios: { some: {} } }, { notasContacto: { some: {} } },
            { asignacionesSegmento: { some: { tenantId } } },
            { analytics: { isNot: null } },
            { progresosMision: { some: { tenantId } } },
            { referidosComoRefiriente: { some: { tenantId } } },
            { referidosComoReferido: { isNot: null } },
            { ejecucionesTrigger: { some: { tenantId } } },
            { ultimaCompra: { not: null } }, { totalComprado: { not: null } },
            { cantidadCompras: { not: null } }, { clv: { not: null } },
            { consentimientos: { not: Prisma.DbNull } }, { preferenciasComunicacion: { not: Prisma.DbNull } },
            { tags: { not: Prisma.DbNull } }, { metadata: { not: Prisma.DbNull } },
            { segmento: { not: null } }, { canalPreferido: { not: null } },
            { fechaNacimiento: { not: null } }, { genero: { not: null } },
            { emailSecondary: { not: null } }, { telefonoSecondary: { not: null } },
            { limiteCredito: { not: null } },
          ],
        },
        select: { clienteId: true },
      });
      const historial = await tx.historialPuntos.findFirst({
        where: { tenantId, clienteId }, select: { historialId: true },
      });
      const cupon = await tx.cuponUso.findFirst({
        where: { tenantId, clienteId }, select: { usoId: true },
      });
      // Una revocación puede haber dejado el consentimiento actual en NULL.
      const auditoriaConsentimiento = !(evidenciaCrm || historial || cupon) && await tx.auditLog.findFirst({
        where: {
          entidad: 'CLIENTE', entidadId: clienteId,
          AND: [
            { detalles: { path: ['tenantId'], equals: tenantId } },
            { detalles: { path: ['tipo'], equals: 'CDP_CONSENTIMIENTO' } },
          ],
        },
        select: { id: true },
      });
      if (evidenciaCrm || historial || cupon || auditoriaConsentimiento) {
        throw new ActionError(
          'No se puede fusionar un cliente con datos o historial protegido hasta reconciliarlo',
          'CRM_HISTORY_MERGE_BLOCKED',
        );
      }

      // Reasignar ventas del secundario al principal
      await tx.venta.updateMany({
        where: { clienteId: input.clienteSecundario, tenantId },
        data: { clienteId: input.clientePrincipal },
      });

      // Reasignar facturas
      await tx.factura.updateMany({
        where: { clienteId: input.clienteSecundario, tenantId },
        data: { clienteId: input.clientePrincipal },
      });

      // Reasignar cuentas por cobrar
      await tx.cuentaPorCobrar.updateMany({
        where: { clienteId: input.clienteSecundario, tenantId },
        data: { clienteId: input.clientePrincipal },
      });

      // Reasignar contratos
      await tx.contrato.updateMany({
        where: { clienteId: input.clienteSecundario, tenantId },
        data: { clienteId: input.clientePrincipal },
      });

      // Reasignar ofertas
      await tx.oferta.updateMany({
        where: { clienteId: input.clienteSecundario, tenantId },
        data: { clienteId: input.clientePrincipal },
      });

      // Reasignar anticipos
      await tx.anticipo.updateMany({
        where: { clienteId: input.clienteSecundario, tenantId },
        data: { clienteId: input.clientePrincipal },
      });

      // Reasignar lealtad si existe
      await tx.clienteLealtad.updateMany({
        where: { clienteId: input.clienteSecundario, tenantId },
        data: { clienteId: input.clientePrincipal },
      });

      // Reasignar segmentos
      await tx.clienteSegmento.updateMany({
        where: { clienteId: input.clienteSecundario, tenantId },
        data: { clienteId: input.clientePrincipal },
      });

      // Registrar la fusión
      await tx.clienteDuplicado.create({
        data: {
          tenantId,
          clientePrincipal: input.clientePrincipal,
          clientesFusionados: [input.clientePrincipal, input.clienteSecundario],
          criteriosMatch: { email: true, telefono: true, nombre: true },
          resueltoPor: user.userId,
        },
      });

      // Eliminar el cliente secundario
      await tx.cliente.delete({
        where: { clienteId, tenantId },
      });
    }, { isolationLevel: 'ReadCommitted' });

    revalidatePath('/busy/cliente');
    return { fusionado: true, clientePrincipal: input.clientePrincipal, clienteEliminado: input.clienteSecundario };
  },
);

/** Guarda solo campos CDP editables y audita el delta bajo el mismo lock y transacción. */
export const actualizarPerfilCdpAction = withAction(async (input: ClienteCdpInput, user: AuthenticatedUser) => {
  requireFeature(user, 'crm-cdp', 'editar el perfil CDP del cliente');
  requirePermission(user, 'operaciones.clientes.gestionar', 'editar el perfil CDP del cliente');
  const tenantId = requireTenant(user);
  const { clienteId, fechaNacimiento, preferenciasComunicacion, consentimientos, tags, ...contacto } = clienteCdpSchema.parse(input);
  await prisma.$transaction(async tx => {
    const [cliente] = await tx.$queryRaw<Array<{ consentimientos: Prisma.JsonValue }>>`
      SELECT "consentimientos" FROM "Cliente" WHERE "clienteId" = ${clienteId} AND "tenantId" = ${tenantId} FOR NO KEY UPDATE`;
    if (!cliente) throw new ActionError('Cliente no encontrado', 'NOT_FOUND');
    await tx.cliente.update({ where: { clienteId, tenantId }, data: {
      ...contacto,
      ...(fechaNacimiento !== undefined ? { fechaNacimiento: fechaNacimiento === null ? null : new Date(fechaNacimiento) } : {}),
      ...(preferenciasComunicacion !== undefined ? { preferenciasComunicacion: preferenciasComunicacion ?? Prisma.DbNull } : {}),
      ...(consentimientos !== undefined ? { consentimientos: consentimientos ?? Prisma.DbNull } : {}),
      ...(tags !== undefined ? { tags: tags ?? Prisma.DbNull } : {}),
    } });
    if (consentimientos !== undefined) {
      const cambios = diffConsentimientos(cliente.consentimientos, consentimientos);
      if (cambios.length) await AuditLogService.logStrict({ accion: 'UPDATE', entidad: 'CLIENTE', entidadId: clienteId,
        usuarioId: user.userId, detalles: { tipo: 'CDP_CONSENTIMIENTO', tenantId, cambios } }, tx);
    }
  });
  revalidatePath('/busy/crm');
  return { actualizado: true as const };
});
