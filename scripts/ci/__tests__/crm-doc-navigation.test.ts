import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = 'docs/modules/crm-fidelizacion';
const readme = readFileSync(root + '/README.md', 'utf8');
const pages = [
  ['crm', ['crm-cdp', 'crm-segmentacion'], 'operaciones.clientes.gestionar'],
  ['lealtad', ['lealtad-programa', 'cupones-promociones'], null],
  ['analitica', ['cliente-analytics'], null],
  ['automatizacion', ['automatizacion-triggers', 'automatizacion-webhooks'], 'operaciones.clientes.gestionar'],
] as const;

describe('navegación de CRM auditado', () => {
  it('enlaza el módulo desde el índice y todas sus guías locales existen', () => {
    expect(readFileSync('docs/README.md', 'utf8')).toContain('(./modules/crm-fidelizacion/README.md)');
    const links = [...readme.matchAll(/\]\(\.\/([^#)]+\.md)\)/g)];
    expect(links.length).toBeGreaterThanOrEqual(8);
    for (const [, file] of links) expect(existsSync(resolve(root, file))).toBe(true);
  });

  it.each(pages)('documenta ruta y controles reales de %s', (slug, features, permission) => {
    const url = '/busy/fidelizacion/' + slug;
    const row = readme.split('\n').find(line => line.startsWith('| `' + url + '` |'));
    expect(row).toBeDefined();
    const sidebar = readFileSync('src/features/sidebar/sidebar-config.ts', 'utf8');
    const page = readFileSync('src/app' + url + '/page.tsx', 'utf8');
    expect(sidebar).toContain('url: "' + url + '"');
    expect(page).toContain('tenantId');
    for (const feature of features) {
      expect(row).toContain('`' + feature + '`');
      expect(page).toContain("'" + feature + "'");
    }
    if (permission) {
      expect(row).toContain(permission);
      expect(page).toContain("'" + permission + "'");
    }
  });

  it('distingue las garantías transaccionales de las funciones pendientes', () => {
    const ledger = readFileSync('src/features/lealtad/services/lealtad-ledger-service.ts', 'utf8');
    const cron = readFileSync('src/app/api/cron/fidelizacion-analytics/route.ts', 'utf8');
    expect(ledger).toContain("crearIdempotenciaKey('COMPRA', ventaId)");
    expect(readme).toContain('COMPRA-{ventaId}');
    expect(readme).not.toContain('fuera de la transacción');
    expect(readme).toContain('CUPON_INVALIDO');
    expect(readme).toContain('CRM_ANALYTICS_CRON_ENABLED');
    expect(cron).toContain('CRON_DESACTIVADO');
    for (const decision of ['D1', 'D2', 'D3', 'D4']) expect(readme).toContain(decision);
  });
});
