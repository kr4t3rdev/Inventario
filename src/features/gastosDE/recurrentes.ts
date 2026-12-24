/**
 * @description Server Actions de gastos recurrentes (F-4). Las plantillas
 * `GastoRecurrente` generan `GastosDE` idempotentes por período con la clave
 * `rec:{plantillaId}:{periodo}`; cada ejecución avanza `proximaGeneracion`
 * según la frecuencia y genera todo lo vencido hasta hoy (tope de 12 ciclos
 * por plantilla para evitar explosiones en tenants inactivos).
 *
 * Incluye `ensureConceptoViaticos` (semilla idempotente del concepto Viáticos
 * por tenant) para los gastos de viáticos por empleado.
 *
 * @module features/gastosDE/recurrentes
 */
'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import { ActionError, withAction } from '@/lib/server-actions';
import { prisma } from '@/lib/prisma';
import { requireFeature, requireTenant } from '@/lib/services/tenant-scope';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import type { Prisma } from '@/generated/prisma/client';
import { acquireAccountingTenantLock } from '@/features/contabilidad/services/accounting-tenant-lock-service';
import { guardAccountingWriteInTransaction } from '@/features/contabilidad/services/period-close-write-guard';

const FRECUENCIAS = [
  'MENSUAL',
  'BIMESTRAL',
  'TRIMESTRAL',
  'SEMESTRAL',
  'ANUAL',
] as const;

type Frecuencia = (typeof FRECUENCIAS)[number];

/** @description Verifica que las referencias opcionales pertenezcan al tenant. */
async function validarReferenciasTenant(
  referencias: { conceptoId?: string | null; elementoId?: string | null; proveedorId?: string | null; empleadoId?: string | null },
  tenantId: string,
): Promise<void> {
  const checks = await Promise.all([
    referencias.conceptoId ? prisma.gastoConcepto.findFirst({ where: { conceptoId: referencias.conceptoId, tenantId }, select: { conceptoId: true } }) : null,
    referencias.elementoId ? prisma.gastoElemento.findFirst({ where: { elementoId: referencias.elementoId, tenantId }, select: { elementoId: true } }) : null,
    referencias.proveedorId ? prisma.vendor.findFirst({ where: { vendorId: referencias.proveedorId, tenantId }, select: { vendorId: true } }) : null,
    referencias.empleadoId ? prisma.empleado.findFirst({ where: { empleadoId: referencias.empleadoId, tenantId }, select: { empleadoId: true } }) : null,
  ]);
  const names = ['concepto', 'elemento', 'proveedor', 'empleado'];
  checks.forEach((check, index) => {
    const key = [referencias.conceptoId, referencias.elementoId, referencias.proveedorId, referencias.empleadoId][index];
    if (key && !check) throw new ActionError(`El ${names[index]} no pertenece a este tenant`, 'NOT_FOUND');
  });
}

const MESES_POR_FRECUENCIA: Record<Frecuencia, number> = {
  MENSUAL: 1,
  BIMESTRAL: 2,
  TRIMESTRAL: 3,
  SEMESTRAL: 6,
  ANUAL: 12,
};

/**
 * @description Avanza una fecha de generación según la frecuencia,
 * preservando el día de generación (1-28 evita problemas de fin de mes).
 */
function avanzarGeneracion(fecha: Date, frecuencia: Frecuencia): Date {
  const siguiente = new Date(fecha);
  siguiente.setUTCMonth(
    siguiente.getUTCMonth() + MESES_POR_FRECUENCIA[frecuencia],
  );
  siguiente.setUTCDate(siguiente.getUTCDate());
  return siguiente;
}

/**
 * @description Período YYYY-MM (UTC) de una fecha de generación.
 */
function periodoDe(fecha: Date): string {
  return `${fecha.getUTCFullYear()}-${String(fecha.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** GastosDE sólo representa unidades enteras CUP; no redondear ni inferir una moneda. */
function assertMontoRepresentable(monto: number, moneda: string) {
  if (!Number.isSafeInteger(monto) || monto <= 0 || monto > 2147483647 || monto % 100 !== 0 || moneda !== 'CUP') {
    throw new ActionError('El gasto recurrente requiere unidades enteras CUP hasta que exista soporte de centavos y otras monedas.', 'MONTO_NO_REPRESENTABLE');
  }
}

const gastoRecurrenteSchema = z.object({
  nombre: z.string().min(1, 'El nombre es requerido').max(120),
  conceptoId: z.string().optional().nullable(),
  elementoId: z.string().optional().nullable(),
  proveedorId: z.string().optional().nullable(),
  empleadoId: z.string().optional().nullable(),
  monto: z.coerce
    .number()
    .int('Debe ser un entero')
    .positive('El monto debe ser mayor a 0'),
  moneda: z.enum(['CUP', 'USD', 'EUR', 'MLC']).default('CUP'),
  frecuencia: z.enum(FRECUENCIAS),
  diaGeneracion: z.coerce
    .number()
    .int()
    .min(1, 'El día debe estar entre 1 y 28')
    .max(28, 'El día debe estar entre 1 y 28'),
  notas: z.string().max(500).optional().nullable(),
});

/**
 * @description Crea una plantilla de gasto recurrente con el primer
 * vencimiento calculado a partir del día de generación.
 * @param {z.input<typeof gastoRecurrenteSchema>} input - Datos de la plantilla.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<object>} Plantilla creada.
 */
export const crearGastoRecurrenteAction = withAction(
  async (
    input: z.input<typeof gastoRecurrenteSchema>,
    user: AuthenticatedUser,
  ) => {
    const parsed = gastoRecurrenteSchema.parse(input);
    const tenantId = requireTenant(user);
    requireFeature(user, 'gastos', 'gestionar gastos recurrentes');
    assertMontoRepresentable(parsed.monto, parsed.moneda);
    await validarReferenciasTenant(parsed, tenantId);

    const hoy = new Date();
    const proxima = new Date(
      Date.UTC(
        hoy.getUTCFullYear(),
        hoy.getUTCMonth(),
        parsed.diaGeneracion,
      ),
    );
    if (proxima <= hoy) {
      proxima.setUTCMonth(proxima.getUTCMonth() + 1);
    }

    const plantilla = await prisma.gastoRecurrente.create({
      data: {
        tenantId,
        nombre: parsed.nombre,
        conceptoId: parsed.conceptoId || null,
        elementoId: parsed.elementoId || null,
        proveedorId: parsed.proveedorId || null,
        empleadoId: parsed.empleadoId || null,
        monto: parsed.monto,
        moneda: parsed.moneda,
        frecuencia: parsed.frecuencia,
        diaGeneracion: parsed.diaGeneracion,
        proximaGeneracion: proxima,
        activo: true,
        notas: parsed.notas || null,
      },
    });

    revalidatePath('/busy/gastosDE');
    return plantilla;
  },
);

/**
 * @description Actualiza una plantilla recurrente (campos editables y estado
 * activo). Solo plantillas del tenant.
 * @param {object} input - { gastoRecurrenteId, ...campos opcionales, activo? }.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<object>} Plantilla actualizada.
 */
export const updateGastoRecurrenteAction = withAction(
  async (
    input: Partial<z.input<typeof gastoRecurrenteSchema>> & {
      gastoRecurrenteId: string;
      activo?: boolean;
    },
    user: AuthenticatedUser,
  ) => {
    const parsed = gastoRecurrenteSchema.partial().extend({
      gastoRecurrenteId: z.string().min(1),
      activo: z.boolean().optional(),
    }).parse(input);
    const tenantId = requireTenant(user);
    requireFeature(user, 'gastos', 'gestionar gastos recurrentes');
    await validarReferenciasTenant(parsed, tenantId);

    const actualizada = await prisma.$transaction(async tx => {
      // El mismo lock protege las lecturas de agenda, edición y generación.
      await acquireAccountingTenantLock(tx, tenantId);
      const existente = await tx.gastoRecurrente.findFirst({
        where: { gastoRecurrenteId: parsed.gastoRecurrenteId, tenantId },
      });
      if (!existente) throw new ActionError('Plantilla no encontrada', 'NOT_FOUND');

      if (input.monto !== undefined || input.moneda !== undefined || parsed.activo === true) {
        assertMontoRepresentable(parsed.monto ?? existente.monto,
          input.moneda !== undefined ? parsed.moneda! : existente.moneda);
      }
      const data: Prisma.GastoRecurrenteUncheckedUpdateInput = {};
      if (parsed.nombre !== undefined) data.nombre = parsed.nombre;
      if (parsed.monto !== undefined) data.monto = parsed.monto;
      if (input.moneda !== undefined) data.moneda = parsed.moneda;
      const cambiaDia = parsed.diaGeneracion !== undefined && parsed.diaGeneracion !== existente.diaGeneracion;
      const cambiaFrecuencia = parsed.frecuencia !== undefined && parsed.frecuencia !== existente.frecuencia;
      if ((cambiaDia || cambiaFrecuencia) && existente.proximaGeneracion <= new Date()) {
        throw new ActionError('Hay ciclos vencidos. Genéralos antes de cambiar la agenda.', 'AGENDA_CON_CICLOS_PENDIENTES');
      }
      if (parsed.frecuencia !== undefined) data.frecuencia = parsed.frecuencia;
      if (cambiaDia) {
        const proxima = new Date(existente.proximaGeneracion);
        proxima.setUTCDate(parsed.diaGeneracion!);
        if (proxima <= new Date()) {
          throw new ActionError('El cambio dejaría una fecha vencida. Conserva una próxima fecha futura.', 'AGENDA_CON_CICLOS_PENDIENTES');
        }
        data.diaGeneracion = parsed.diaGeneracion;
        data.proximaGeneracion = proxima;
      }
      if (parsed.conceptoId !== undefined) data.conceptoId = parsed.conceptoId;
      if (parsed.elementoId !== undefined) data.elementoId = parsed.elementoId;
      if (parsed.proveedorId !== undefined) data.proveedorId = parsed.proveedorId;
      if (parsed.empleadoId !== undefined) data.empleadoId = parsed.empleadoId;
      if (parsed.notas !== undefined) data.notas = parsed.notas;
      if (parsed.activo !== undefined) data.activo = parsed.activo;

      return tx.gastoRecurrente.update({
        where: { gastoRecurrenteId: parsed.gastoRecurrenteId, tenantId },
        data,
      });
    });

    revalidatePath('/busy/gastosDE');
    return actualizada;
  },
);

/**
 * @description Lista las plantillas recurrentes del tenant (activas primero).
 * @param {object} params - { soloActivas?: boolean }.
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<object>} Lista de plantillas.
 */
export const listarGastoRecurrentesAction = withAction(
  async (
    params: { soloActivas?: boolean } = {},
    user: AuthenticatedUser,
  ) => {
    const tenantId = requireTenant(user);
    requireFeature(user, 'gastos', 'consultar gastos recurrentes');

    const items = await prisma.gastoRecurrente.findMany({
      where: {
        tenantId,
        ...(params.soloActivas ? { activo: true } : {}),
      },
      orderBy: [{ activo: 'desc' }, { createdAt: 'desc' }],
    });
    return { items };
  },
);

/**
 * @description Genera los GastosDE vencidos de todas las plantillas activas.
 * Idempotente por `rec:{plantillaId}:{periodo}`: una re-ejecución no duplica.
 * Genera todo lo atrasado hasta hoy con tope de 12 ciclos por plantilla.
 * @param {object} params - Reservado (sin parámetros requeridos).
 * @param {AuthenticatedUser} user - Usuario autenticado.
 * @returns {Promise<object>} { generados, omitidos } por plantilla procesada.
 */
export const generarGastosRecurrentesAction = withAction(
  async (_params: Record<string, never> = {}, user: AuthenticatedUser) => {
    const tenantId = requireTenant(user);
    requireFeature(user, 'gastos', 'generar gastos recurrentes');

    const plantillas = await prisma.gastoRecurrente.findMany({
      where: { tenantId, activo: true },
      select: { gastoRecurrenteId: true },
    });

    const hoy = new Date();
    let generados = 0;
    let omitidos = 0;
    const bloqueados: { gastoRecurrenteId: string; nombre: string; periodo: string; codigo: string; motivo: string }[] = [];

    for (const { gastoRecurrenteId } of plantillas) {
      const resultado = await prisma.$transaction(async tx => {
        await acquireAccountingTenantLock(tx, tenantId);
        // La lista inicial sólo identifica candidatos; una edición o desactivación
        // confirmada antes del lock debe prevalecer.
        const plantilla = await tx.gastoRecurrente.findFirst({
          where: { gastoRecurrenteId, tenantId, activo: true },
        });
        let creados = 0, existentes = 0;
        if (!plantilla) return { creados, existentes };

        let proxima = new Date(plantilla.proximaGeneracion);
        const frecuencia = plantilla.frecuencia as Frecuencia;
        for (let ciclos = 0; proxima <= hoy && ciclos < 12; ciclos++) {
          const periodo = periodoDe(proxima);
          try {
            assertMontoRepresentable(plantilla.monto, plantilla.moneda);
            if (!FRECUENCIAS.includes(frecuencia) || proxima.getUTCDate() !== plantilla.diaGeneracion) {
              throw new ActionError('La agenda histórica no coincide con el cursor; requiere revisión.', 'AGENDA_INCONSISTENTE');
            }
            // Misma fecha documental YYYY-MM (primer día UTC) y mismo guard
            // transaccional que el resto de los writers contables.
            await guardAccountingWriteInTransaction({
              client: tx, tenantId, actorId: user.userId,
              businessDate: new Date(`${periodo}-01T00:00:00Z`),
            });
          } catch (error) {
            if (!(error instanceof ActionError) || !(error.code.startsWith('PERIODO_') ||
              ['MONTO_NO_REPRESENTABLE', 'AGENDA_INCONSISTENTE'].includes(error.code))) throw error;
            return { creados, existentes, bloqueo: {
              gastoRecurrenteId, nombre: plantilla.nombre, periodo, codigo: error.code, motivo: error.message,
            } };
          }

          const clave = `rec:${gastoRecurrenteId}:${periodo}`;
          const siguiente = avanzarGeneracion(proxima, frecuencia);
          const existente = await tx.gastosDE.findUnique({
            where: { tenantId_claveIdempotencia: { tenantId, claveIdempotencia: clave } },
          });
          if (existente) {
            existentes += 1;
          } else {
            const vendor = plantilla.proveedorId ? await tx.vendor.findFirst({
              where: { vendorId: plantilla.proveedorId, tenantId }, select: { nombre: true },
            }) : null;
            await tx.gastosDE.create({
              data: {
                tenantId,
                conceptoId: plantilla.conceptoId,
                elementoId: plantilla.elementoId,
                proveedorId: plantilla.proveedorId,
                empleadoId: plantilla.empleadoId,
                proveedor: vendor?.nombre ?? 'Gasto recurrente',
                estado: 'PENDIENTE',
                monto: plantilla.monto / 100,
                periodo,
                descripcion: `${plantilla.nombre} (recurrente ${periodo})`,
                gastoRecurrenteId,
                claveIdempotencia: clave,
              },
            });
            creados += 1;
          }
          await tx.gastoRecurrente.update({
            where: { gastoRecurrenteId, tenantId },
            data: { proximaGeneracion: siguiente },
          });
          proxima = siguiente;
        }
        return { creados, existentes };
      });
      generados += resultado.creados;
      omitidos += resultado.existentes;
      if (resultado.bloqueo) bloqueados.push(resultado.bloqueo);
    }

    revalidatePath('/busy/gastosDE');
    return { generados, omitidos, bloqueados, plantillasProcesadas: plantillas.length };
  },
);

/**
 * @description Siembra (idempotente) el concepto "Viáticos" por tenant y
 * devuelve su identificador. Usado por el flujo de gastos de viáticos.
 * @param {any} db - Cliente Prisma (global o transacción).
 * @param {string} tenantId - Tenant.
 * @returns {Promise<string>} conceptoId del concepto Viáticos.
 */
export async function ensureConceptoViaticos(
  db: any,
  tenantId: string,
): Promise<string> {
  const existente = await db.gastoConcepto.findFirst({
    where: { tenantId, nombre: 'Viáticos' },
  });
  if (existente) return existente.conceptoId;
  const creado = await db.gastoConcepto.create({
    data: { tenantId, nombre: 'Viáticos', isActive: true },
  });
  return creado.conceptoId;
}
