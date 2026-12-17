import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SIDEBAR_CONFIG } from './sidebar-config';
import { buildVisibleSidebarGroups } from './build-visible-groups';
import type { SidebarAccessContext } from './types';

const base: SidebarAccessContext = {
  role: 'regularUser', tenantRole: 'dependiente', tenantId: 't1',
  planFeatures: {}, planName: null, isBusyRoute: true, permissions: [],
};
const items = (exp: Partial<SidebarAccessContext>) => buildVisibleSidebarGroups(SIDEBAR_CONFIG, { ...base, ...exp })
  .find(g => g.title === 'Fidelización')?.items ?? [];
const urls = (exp: Partial<SidebarAccessContext>) => items(exp).map(i => i.url);

describe('navegación Fidelización', () => {
  it.each([
    ['crm-cdp', '/busy/fidelizacion/crm'], ['crm-segmentacion', '/busy/fidelizacion/crm'],
    ['lealtad-programa', '/busy/fidelizacion/lealtad'],
    ['cliente-analytics', '/busy/fidelizacion/analitica'],
  ])('lector con feature %s ve solo la ruta correspondiente', (feature, url) => {
    expect(urls({ planFeatures: { [feature]: true } })).toEqual([url]);
  });
  it('si solo hay licencia de cupones, la ruta requiere permiso de gestión', () => {
    const planFeatures = { 'cupones-promociones': true };
    expect(urls({ planFeatures, permissions: ['ventas.venta.registrar'] })).toEqual([]);
    expect(urls({ planFeatures, permissions: ['operaciones.cupones.gestionar'] })).toEqual(['/busy/fidelizacion/lealtad']);
  });
  it.each(['automatizacion-webhooks', 'automatizacion-triggers'])('automatización requiere permiso exacto para %s', feature => {
    const planFeatures = { [feature]: true };
    expect(urls({ planFeatures })).toEqual([]);
    expect(urls({ planFeatures, permissions: ['operaciones.cuadres.gestionar'] })).toEqual([]);
    expect(urls({ planFeatures, permissions: ['operaciones.clientes.gestionar'] })).toEqual(['/busy/fidelizacion/automatizacion']);
  });
  it('no hay grupo sin tenant ni sin licencia; admin con tenant ve las cuatro páginas reales', () => {
    expect(urls({})).toEqual([]);
    expect(urls({ role: 'admin', tenantId: null })).toEqual([]);
    const adminItems = items({ role: 'admin' });
    expect(adminItems).toHaveLength(4);
    expect(new Set(adminItems.map(i => i.url)).size).toBe(4);
    for (const item of adminItems) expect(existsSync(`src/app${item.url}/page.tsx`)).toBe(true);
  });
});
