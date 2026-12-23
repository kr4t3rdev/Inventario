export const MAX_INTENTOS_ANALYTICS = 3;
export const MAX_TENANTS_POR_EJECUCION = 10;
export type VentanaAnalytics = { jornada: string; inicio: Date; fin: Date };
export type CursorAnalytics = { tenantId: string; jornada: string | null; estado: string; intentos: number;
  ultimoIntentoEn: Date | null; proximoIntentoEn: Date | null; leaseVence: Date | null };

/** Jornada civil UTC, independiente del huso horario del servidor o tenant. */
export function convertirVentanaAnalytics(ahora: Date): VentanaAnalytics | null {
  if (!Number.isFinite(ahora.getTime()) || ahora.getUTCHours() < 8 || ahora.getUTCHours() >= 10) return null;
  const jornada = ahora.toISOString().slice(0, 10);
  return { jornada, inicio: new Date(jornada + 'T08:00:00Z'), fin: new Date(jornada + 'T10:00:00Z') };
}

export function cursorElegible(cursor: CursorAnalytics | undefined, ventana: VentanaAnalytics, ahora: Date): boolean {
  if (ahora < ventana.inicio || ahora >= ventana.fin) return false;
  if (!cursor) return true;
  if (cursor.estado === 'EN_PROCESO' && (!cursor.leaseVence || cursor.leaseVence > ahora)) return false;
  if (!cursor.jornada || cursor.jornada < ventana.jornada) return true;
  if (cursor.jornada > ventana.jornada) return false;
  // Incluir lease expirado del último intento para que la reclamación lo cierre como agotado.
  if (cursor.estado === 'EN_PROCESO') return true;
  if (cursor.intentos >= MAX_INTENTOS_ANALYTICS) return false;
  return cursor.estado === 'PENDIENTE' ||
    (cursor.estado === 'REINTENTO' && !!cursor.proximoIntentoEn && cursor.proximoIntentoEn <= ahora);
}

/** Cursor durable por empresa: primero quien nunca fue admitido, luego la última admisión más antigua. */
export function ordenarCandidatosAnalytics(tenantIds: string[], cursores: CursorAnalytics[], ventana: VentanaAnalytics, ahora: Date): string[] {
  const mapa = new Map(cursores.map(c => [c.tenantId, c]));
  const ultimo = (id: string) => mapa.get(id)?.ultimoIntentoEn?.getTime() ?? -Infinity;
  return [...new Set(tenantIds)].filter(id => cursorElegible(mapa.get(id), ventana, ahora))
    .sort((a,b) => ultimo(a) === ultimo(b) ? a.localeCompare(b) : ultimo(a) - ultimo(b));
}
