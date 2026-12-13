import { describe, expect, it } from 'vitest';
import { clienteCdpSchema } from '../schemas';
import { diffConsentimientos } from '../services/cdp-perfil-service';

describe('contrato de edición CDP', () => {
  it('permite actualizar un campo o limpiar valores explícitamente', () => {
    expect(clienteCdpSchema.parse({ clienteId: 'c1', email: null, consentimientos: null })).toEqual({ clienteId: 'c1', email: null, consentimientos: null });
    expect(clienteCdpSchema.parse({ clienteId: 'c1', fechaNacimiento: '2000-02-29', canalPreferido: 'POS' })).toMatchObject({ fechaNacimiento: '2000-02-29' });
  });
  it.each([{ clienteId: '' }, { tenantId: 'ajeno' }, { totalComprado: 999 }, { email: 'invalido' }, { fechaNacimiento: '2026-02-30' },
    { canalPreferido: 'OTRO' }, { consentimientos: { marketing: 'true' } }, { consentimientos: { permisoNuevo: true } }, { tags: Array(21).fill('tag') }])('rechaza input inválido %j', input => {
    expect(clienteCdpSchema.safeParse({ clienteId: 'c1', ...input }).success).toBe(false);
  });
  it('registra revocaciones y concesiones, incluida limpieza null, sin elevar valores legacy', () => {
    expect(diffConsentimientos({ marketing: true, analytics: 'true', shared: false }, { analytics: true })).toEqual([
      { clave: 'analytics', antes: false, despues: true }, { clave: 'marketing', antes: true, despues: false },
    ]);
    expect(diffConsentimientos({ marketing: true }, null)).toEqual([{ clave: 'marketing', antes: true, despues: false }]);
    expect(diffConsentimientos(null, { marketing: false })).toEqual([]);
  });
});
