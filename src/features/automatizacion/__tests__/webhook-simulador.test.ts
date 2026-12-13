import { describe, expect, it, vi } from 'vitest';
import { simularWebhookLealtad } from '../services/webhook-simulador';
import { generarHMACSignature, verificarHMACSignature } from '../services/webhook-dispatcher';
import { crearEventoLealtad, type EventoLealtadInput } from '../services/evento-lealtad';

const fixture = {
  tipo: 'puntos_acumulados',
  tenantId: 'tenant-test',
  clienteId: 'cliente-test',
  referenciaId: 'venta-test',
  datos: { puntos: 7 },
  ahora: new Date('2026-12-10T00:00:00.000Z'),
} as const;
const secreto = 'clave-sintetica';

describe('firma y transporte simulado de eventos', () => {
  it('coincide con un vector HMAC-SHA256 conocido y rechaza la clave vacía', () => {
    const cuerpo = 'The quick brown fox jumps over the lazy dog';
    const hex = 'f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8';
    expect(generarHMACSignature(cuerpo, 'key')).toBe(Buffer.from(hex, 'hex').toString('base64'));
    expect(() => generarHMACSignature(cuerpo, '')).toThrow();
    expect(() => generarHMACSignature(cuerpo, '  ')).toThrow();
  });

  it('no acepta HMAC generado con clave vacía, firma alterada ni formato inválido', () => {
    const firma = generarHMACSignature('evento', secreto);
    const firmaSinClave = '0Xq5W/A33Ocj0I97gupOfuHUUWIf0AhpGWVI/F8Oy5Q=';
    expect(verificarHMACSignature('evento', firmaSinClave, '')).toBe(false);
    expect(verificarHMACSignature('evento', firma, secreto)).toBe(true);
    expect(verificarHMACSignature('otra cosa', firma, secreto)).toBe(false);
    expect(verificarHMACSignature('evento', firma, 'otra')).toBe(false);
    expect(verificarHMACSignature('evento', firma, '  ')).toBe(false);
    const modificada = (firma[0] === 'A' ? 'B' : 'A') + firma.slice(1);
    expect(verificarHMACSignature('evento', modificada, secreto)).toBe(false);
    expect(verificarHMACSignature('evento', firma + ' ', secreto)).toBe(false);
    expect(verificarHMACSignature('evento', 'invalid', secreto)).toBe(false);
  });

  it('simula el cuerpo firmado sin red, sin secreto en el resultado y sin entrega', () => {
    const red = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Sin red'));
    try {
      const resultado = simularWebhookLealtad(fixture, secreto);
      expect(resultado).toEqual(simularWebhookLealtad(fixture, secreto));
      expect(resultado.estado).toBe('SIMULADO');
      expect(resultado.eventoId).toBe(crearEventoLealtad(fixture).id);
      expect(JSON.parse(resultado.cuerpo)).toEqual(crearEventoLealtad(fixture));
      expect(verificarHMACSignature(resultado.cuerpo, resultado.firma, secreto)).toBe(true);
      expect(JSON.stringify(resultado)).not.toContain(secreto);
      expect(red).not.toHaveBeenCalled();
      const inválido = { ...fixture, destino: 'https://example.invalid' } as EventoLealtadInput;
      expect(() => simularWebhookLealtad(inválido, secreto)).toThrow();
    } finally {
      red.mockRestore();
    }
  });
});
