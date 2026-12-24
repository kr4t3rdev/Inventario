import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { ActionError } from '@/lib/server-actions';
import { createSeriesForTenant } from '@/features/series-facturacion/services/series-mutation-service';
import { POST } from '../route';

vi.mock('@/lib/prisma', () => ({ default: {}, prisma: {} }));
vi.mock('@/lib/auth-middleware', () => ({
  withAuthGet: (handler: unknown) => handler,
  withAuthPost: (handler: (req: NextRequest, ctx: object, user: object) => unknown) =>
    (req: NextRequest, ctx: object) => handler(req, ctx, { userId: 'fixture-user', tenantId: 'fixture-tenant' }),
}));
vi.mock('@/features/series-facturacion/services/series-mutation-service', () => ({ createSeriesForTenant: vi.fn() }));

const request = () => new NextRequest('http://localhost/api/series-facturacion', {
  method: 'POST', body: JSON.stringify({ prefijo: 'FV', descripcion: 'Facturación', esPorDefecto: true }),
});

describe('ordinary series configuration adapter', () => {
  it('delegates default creation to the shared transactional writer', async () => {
    vi.mocked(createSeriesForTenant).mockResolvedValue({ serieId: 'fixture-series' } as never);
    const result = await POST(request(), {} as never);
    expect(result.status).toBe(201);
    expect(createSeriesForTenant).toHaveBeenCalledWith('fixture-tenant', { prefijo: 'FV', descripcion: 'Facturación', esPorDefecto: true });
  });
  it('preserves duplicate-prefix status from the business writer', async () => {
    vi.mocked(createSeriesForTenant).mockRejectedValue(new ActionError('Prefijo duplicado', 'DUPLICATE'));
    const result = await POST(request(), {} as never);
    expect(result.status).toBe(409);
  });
});
