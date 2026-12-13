import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { proxy } from '@/proxy';
import { GET } from '../route';

const mocks = vi.hoisted(() => ({ findMany: vi.fn(), ejecutar: vi.fn() }));
vi.mock('@/lib/db/platform-prisma', () => ({ prismaPlatform: { tenantLicense: { findMany: mocks.findMany } } }));
vi.mock('@/features/cliente-analytics/jobs/analytics-cron-orchestrator', () => ({ ejecutarAnalyticsPorTenant: mocks.ejecutar }));

const request = (secret?: string) => new NextRequest('http://localhost/api/cron/fidelizacion-analytics', {
  headers: secret === undefined ? {} : { authorization: secret },
});
const licencia = (tenantId: string, plan: boolean) => ({
  tenantId, tenantLicenseId: tenantId, activa: true, inicio: new Date('2026-01-01'), expiracion: new Date('2027-01-01'),
  features: null, featureOverrides: null, plan: { features: { 'cliente-analytics': plan } },
});

describe('cron analytics protegido, desactivado por defecto', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv('CRON_SECRET', 'synthetic-secret');
    vi.stubEnv('CRM_ANALYTICS_CRON_ENABLED', 'true');
    mocks.findMany.mockResolvedValue([licencia('a', true), licencia('b', false)]);
    mocks.ejecutar.mockResolvedValue({ status: 207, resultados: [{ tenantId: 'a', estado: 'parcial' }], clientesActualizados: 2 });
  });
  afterEach(() => vi.unstubAllEnvs());

  it.each([undefined, 'Bearer incorrecto', 'synthetic-secret'])('rechaza sin Bearer exacto (%s)', async token => {
    expect((await GET(request(token))).status).toBe(401);
    expect(mocks.findMany).not.toHaveBeenCalled();
  });
  it('sin configuración de secreto falla cerrado, aun si cron habilitado', async () => {
    vi.stubEnv('CRON_SECRET', '');
    expect((await GET(request('Bearer synthetic-secret'))).status).toBe(401);
    expect(mocks.findMany).not.toHaveBeenCalled();
  });
  it('permanece desactivado hasta habilitación explícita', async () => {
    vi.stubEnv('CRM_ANALYTICS_CRON_ENABLED', '');
    expect((await GET(request('Bearer synthetic-secret'))).status).toBe(503);
    expect(mocks.findMany).not.toHaveBeenCalled();
    expect(mocks.ejecutar).not.toHaveBeenCalled();
  });
  it('entry point Bearer atraviesa proxy, resuelve licencias vigentes y conserva HTTP parcial', async () => {
    const req = request('Bearer synthetic-secret');
    expect((await proxy(req)).status).toBe(200);
    const result = await GET(req);
    expect(result.status).toBe(207);
    expect(await result.json()).toMatchObject({ tenantIds: ['a'], clientesActualizados: 2, resultados: [{ tenantId: 'a', estado: 'parcial' }] });
    expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { activa: true, inicio: { lte: expect.any(Date) }, expiracion: { gt: expect.any(Date) } },
    }));
    expect(mocks.ejecutar).toHaveBeenCalledWith(['a'], expect.any(Number));
  });
  it('si falla descubrimiento no ejecuta tenants ni devuelve información interna', async () => {
    mocks.findMany.mockRejectedValue(new Error('detalle SQL privado'));
    const r = await GET(request('Bearer synthetic-secret'));
    expect(r.status).toBe(500);
    expect(await r.json()).toEqual({ error: 'LICENCIAS_NO_DISPONIBLES' });
    expect(mocks.ejecutar).not.toHaveBeenCalled();
  });
});
