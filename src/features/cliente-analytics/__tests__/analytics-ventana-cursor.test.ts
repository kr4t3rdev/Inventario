import { expect, it } from 'vitest';
import { convertirVentanaAnalytics, ordenarCandidatosAnalytics, type CursorAnalytics } from '../jobs/analytics-ventana-cursor';

const ahora = new Date('2026-12-14T08:30:00Z');
const ventana = { jornada: '2026-12-14', inicio: new Date('2026-12-14T08:00:00Z'), fin: new Date('2026-12-14T10:00:00Z') };
const cursor = (tenantId: string, cambios: Partial<CursorAnalytics> = {}): CursorAnalytics => ({
  tenantId, jornada: '2026-12-13', estado: 'COMPLETO', intentos: 1, ultimoIntentoEn: new Date('2026-12-13T08:00:00Z'),
  proximoIntentoEn: null, leaseVence: null, ...cambios,
});
it('ventana UTC exacta y estable ante DST, no ejecuta fuera de 08:00–10:00', () => {
  expect(convertirVentanaAnalytics(ahora)).toEqual(ventana);
  expect(convertirVentanaAnalytics(ventana.inicio)).toEqual(ventana);
  expect(convertirVentanaAnalytics(new Date(ventana.fin.getTime() - 1))).toEqual(ventana);
  for (const fecha of [ventana.fin, new Date(ventana.inicio.getTime()-1), new Date('2026-07-01T04:00:00Z')]) expect(convertirVentanaAnalytics(fecha)).toBeNull();
  expect(convertirVentanaAnalytics(new Date('2026-07-01T08:00:00Z'))?.jornada).toBe('2026-07-01');
});
it('cursor persistente prioriza nunca intentados y más antiguos, no reinicia orden al repetir', () => {
  const estados = [cursor('b'), cursor('a', { ultimoIntentoEn: new Date('2026-12-12T08:00:00Z') }),
    cursor('c', { jornada: ventana.jornada, estado: 'REINTENTO', proximoIntentoEn: new Date(ahora.getTime()-1), ultimoIntentoEn: ahora })];
  expect(ordenarCandidatosAnalytics(['c','b','d','a','d'], estados, ventana, ahora)).toEqual(['d','a','b','c']);
});
it('omite éxito/terminal, no procesa lease vivo ni reintento anterior al vencimiento', () => {
  const estados = [
    cursor('completo',{ jornada: ventana.jornada, estado:'COMPLETO' }),
    cursor('agotado',{ jornada: ventana.jornada, estado:'AGOTADO', intentos:3 }),
    cursor('vivo',{ jornada: ventana.jornada, estado:'EN_PROCESO', leaseVence: new Date(ahora.getTime()+1) }),
    cursor('futuro',{ jornada: ventana.jornada, estado:'REINTENTO', proximoIntentoEn: new Date(ahora.getTime()+1) }),
    cursor('expirado',{ jornada: ventana.jornada, estado:'EN_PROCESO', leaseVence: ahora, intentos:3 }),
    cursor('debido',{ jornada: ventana.jornada, estado:'REINTENTO', proximoIntentoEn: ahora, intentos:2 }),
  ];
  expect(ordenarCandidatosAnalytics(estados.map(s=>s.tenantId), estados, ventana, ahora)).toEqual(['debido','expirado']);
});
