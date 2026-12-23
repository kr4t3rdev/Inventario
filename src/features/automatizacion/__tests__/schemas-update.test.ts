import { expect, it } from 'vitest';
import { triggerAutomatizacionUpdateSchema, webhookLealtadUpdateSchema } from '../schemas';

it('un PATCH no reactiva triggers ni sustituye condiciones, payload o demora omitidos', () => {
  expect(triggerAutomatizacionUpdateSchema.parse({ triggerId: 't', nombre: 'Nuevo' }))
    .toEqual({ triggerId: 't', nombre: 'Nuevo' });
  expect(triggerAutomatizacionUpdateSchema.parse({ triggerId: 't', activo: false, delayMinutos: 0 }))
    .toEqual({ triggerId: 't', activo: false, delayMinutos: 0 });
});

it('un PATCH no reactiva un webhook omitido', () => {
  expect(webhookLealtadUpdateSchema.parse({ webhookId: 'w' })).toEqual({ webhookId: 'w' });
  expect(webhookLealtadUpdateSchema.parse({ webhookId: 'w', activo: false }))
    .toEqual({ webhookId: 'w', activo: false });
});
