/**
 * @description Tipos para la feature de Turnos de Punto de Venta.
 */
import type {
  TurnoPuntoVenta as PrismaTurnoPuntoVenta,
  EstadoTurno as PrismaEstadoTurno,
} from '@/generated/prisma/client';

export type TurnoPuntoVenta = PrismaTurnoPuntoVenta;
export type EstadoTurno = PrismaEstadoTurno;
