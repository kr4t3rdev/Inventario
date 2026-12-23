import { describe, expect, it } from 'vitest';
import { CRM_FEATURE_KEYS, FEATURE_REGISTRY } from '@/features/planes/feature-registry';

const expected = [
  'crm-cdp', 'crm-segmentacion', 'lealtad-programa', 'lealtad-gamificacion',
  'lealtad-referidos', 'cupones-promociones', 'cupones-ab-testing', 'cliente-analytics',
  'cliente-churn', 'cliente-retencion', 'cliente-basket', 'automatizacion-triggers',
  'automatizacion-webhooks', 'fidelizacion-dashboard',
];

describe('catálogo de CRM y fidelización', () => {
  it('declara 14 claves canónicas únicas, cada una registrada exactamente una vez', () => {
    expect([...(CRM_FEATURE_KEYS ?? [])].sort()).toEqual([...expected].sort());
    for (const key of expected) {
      expect(FEATURE_REGISTRY.filter(feature => feature.key === key)).toHaveLength(1);
    }
  });

  it('clasifica retención como funcionalidad de ventas', () => {
    expect(FEATURE_REGISTRY.find(feature => feature.key === 'cliente-retencion'))
      .toMatchObject({ category: 'ventas', label: expect.stringMatching(/retención/i) });
  });
});
