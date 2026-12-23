import type { Prisma } from '@/generated/prisma/client';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { hasFeature } from '@/lib/services/tenant-scope';
import { ActionError } from '@/lib/server-actions/types';
import type { ValidacionParams } from '@/features/cupones/services/cupon-validator';
import type { BeneficioCashback } from '@/features/cupones/services/cashback-calculo';
import type { CashbackReserva } from '@/features/cupones/services/cashback-reserva';

// El contrato de Venta POS y DevolucionVenta usa centavos CUP, no la moneda funcional del costo FIFO.
export async function cargarCashbackPos(db: Pick<Prisma.TransactionClient, 'programaLealtad'>, user: AuthenticatedUser,
  tenantId: string, clienteId: string | null | undefined, descuentoVenta: number):
  Promise<{ programaId: string; contexto: NonNullable<ValidacionParams['cashback']> } | null> {
  if (process.env.CRM_CASHBACK_PUNTOS_ENABLED !== 'true' || !tenantId || user.tenantId !== tenantId || !clienteId ||
    !hasFeature(user, 'cupones-promociones') || !hasFeature(user, 'lealtad-programa')) return null;
  const programa = await db.programaLealtad.findFirst({
    where: { tenantId, activo: true }, orderBy: { programaId: 'asc' },
    select: { programaId: true, activo: true, monedaCanje: true, puntosMinimos: true, valorCanje: true },
  });
  if (!programa?.activo || programa.monedaCanje !== 'CUP') return null;
  return { programaId: programa.programaId, contexto: { habilitado: true, descuentoVenta, monedaVenta: 'CUP', programa } };
}

/** Conserva la relación índice canónico→VentaItem que se escribió dentro de la misma venta. */
export function snapshotCashbackPos(programaId: string, beneficio: BeneficioCashback,
  items: readonly { id?: string; cantidad: number }[]): CashbackReserva {
  const lineas = beneficio.lineas.map(l => {
    const item = items[l.indice];
    if (!item?.id || item.cantidad !== l.cantidad) throw new ActionError('Cupón no válido', 'CUPON_INVALIDO');
    return { ventaItemId: item.id, cantidadOriginal: item.cantidad, baseElegibleCentavos: l.baseElegibleCentavos };
  });
  return { ...beneficio, programaId, lineas };
}
