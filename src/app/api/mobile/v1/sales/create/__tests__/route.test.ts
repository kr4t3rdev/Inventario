import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

vi.mock('@/lib/auth-middleware', () => ({
  authenticateUser: vi.fn(),
}));

vi.mock('@/features/ventas/services/venta-mutation-service', () => ({
  VentaMutationService: {
    create: vi.fn(),
  },
}));

import { authenticateUser } from '@/lib/auth-middleware';
import { ActionError } from '@/lib/server-actions';
import { createVentaSchema } from '@/features/ventas/schemas';
import { VentaMutationService } from '@/features/ventas/services/venta-mutation-service';
import { POST } from '../route';
import { POST as syncSale } from '../../sync/route';

const mockUser = {
  userId: 'u1',
  name: 'Test User',
  email: 'test@example.com',
  role: 'admin',
  isActive: true,
  tenantId: 'tenant-1',
  tenantRole: 'manager',
  planFeatures: { facturacion: true },
};

describe('mobile sales create route', () => {
  it('exige una clave en la ruta de sincronización', async () => {
    const response = await syncSale(new NextRequest('http://localhost/api/mobile/v1/sales/sync', {
      method: 'POST', body: '{}',
    }));
    expect(response.status).toBe(400);
    expect(VentaMutationService.create).not.toHaveBeenCalled();
  });

  it('rechaza claves inválidas antes de crear la venta', async () => {
    vi.mocked(authenticateUser).mockResolvedValue({ user: mockUser } as never);
    const response = await POST(new NextRequest('http://localhost/api/mobile/v1/sales/create', {
      method: 'POST', headers: { 'Idempotency-Key': 'mal' }, body: '{}',
    }));
    expect(response.status).toBe(400);
    expect(VentaMutationService.create).not.toHaveBeenCalled();
  });

  it('propaga la clave y devuelve 409 si cambia el contenido', async () => {
    vi.mocked(authenticateUser).mockResolvedValue({ user: mockUser } as never);
    const key = '78910123-aaaa-4000-8000-123456789abc';
    vi.mocked(VentaMutationService.create).mockRejectedValueOnce(
      new ActionError('Contenido diferente', 'IDEMPOTENCY_CONFLICT'),
    );
    const response = await syncSale(new NextRequest('http://localhost/api/mobile/v1/sales/sync', {
      method: 'POST', headers: { 'Idempotency-Key': key }, body: '{}',
    }));
    expect(VentaMutationService.create).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: key }),
    );
    expect(response.status).toBe(409);
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns 401 when bearer auth is missing', async () => {
    vi.mocked(authenticateUser).mockResolvedValue(
      NextResponse.json({ error: 'Token no proporcionado' }, { status: 401 }) as never,
    );

    const request = new NextRequest('http://localhost/api/mobile/v1/sales/create', { method: 'POST' });
    const response = await POST(request);

    expect(response.status).toBe(401);
  });

  it('creates a sale for the authenticated tenant', async () => {
    vi.mocked(authenticateUser).mockResolvedValue({ user: mockUser } as never);
    vi.mocked(VentaMutationService.create).mockResolvedValue({ ventaId: 'v-1', total: 1000 } as never);

    const request = new NextRequest('http://localhost/api/mobile/v1/sales/create', {
      method: 'POST',
      headers: { authorization: 'Bearer mobile-access', 'content-type': 'application/json' },
      body: JSON.stringify({
        puntoDeVentaId: 'pv-1',
        metodoPago: 'EFECTIVO', montoEfectivo: 1000,
        items: [{ productoId: 'prod-1', cantidad: 2, precioUnitario: 500 }],
      }),
    });

    const response = await POST(request);
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.ventaId).toBe('v-1');
    expect(VentaMutationService.create).toHaveBeenCalledWith({
      input: {
        puntoDeVentaId: 'pv-1',
        metodoPago: 'EFECTIVO', montoEfectivo: 1000,
        items: [{ productoId: 'prod-1', cantidad: 2, precioUnitario: 500 }],
      },
      user: mockUser,
    });
  });

  it('maps stock errors to 400', async () => {
    vi.mocked(authenticateUser).mockResolvedValue({ user: mockUser } as never);
    vi.mocked(VentaMutationService.create).mockRejectedValue(
      new ActionError('Stock insuficiente', 'STOCK_INSUFICIENTE'),
    );

    const request = new NextRequest('http://localhost/api/mobile/v1/sales/create', {
      method: 'POST',
      headers: { authorization: 'Bearer mobile-access', 'content-type': 'application/json' },
      body: JSON.stringify({ puntoDeVentaId: 'pv-1', items: [{ productoId: 'prod-1', cantidad: 1, precioUnitario: 10 }] }),
    });

    const response = await POST(request);
    const data = await response.json();

    expect(response.status).toBe(400);
    expect(data.error).toBe('Stock insuficiente');
  });

  it('returns 400 for an invalid payment breakdown rejected by the shared schema', async () => {
    vi.mocked(authenticateUser).mockResolvedValue({ user: mockUser } as never);
    const input = { puntoDeVentaId: 'pv-1', items: [{ productoId: 'prod-1', cantidad: 1, precioUnitario: 500 }],
      metodoPago: 'MIXTO', montoEfectivo: 200, montoTarjeta: 100 };
    const parsed = createVentaSchema.safeParse(input);
    if (parsed.success) throw new Error('Expected invalid payment');
    vi.mocked(VentaMutationService.create).mockRejectedValueOnce(parsed.error);
    const response = await POST(new NextRequest('http://localhost/api/mobile/v1/sales/create', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
    }));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
  });
  it.each([
    { tipoVencimiento: 'fecha' },
    { fechaVencimiento: 'inválida' },
    { tipoVencimiento: 'contra_pago', fechaVencimiento: '2030-01-01' },
    { tipoVencimiento: 'plazo', fechaVencimiento: '2030-01-01' },
  ])('devuelve HTTP 400 para un vencimiento inválido (%o)', async vencimiento => {
    vi.mocked(authenticateUser).mockResolvedValue({ user: mockUser } as never);
    vi.mocked(VentaMutationService.create).mockImplementationOnce(async ({ input }) => createVentaSchema.parse(input) as never);
    const input = { puntoDeVentaId: 'pv-1', items: [{ productoId: 'prod-1', cantidad: 1, precioUnitario: 500 }], ...vencimiento };
    const response = await POST(new NextRequest('http://localhost/api/mobile/v1/sales/create', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
    }));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: 'VALIDATION_ERROR', details: { fechaVencimiento: [expect.any(String)] } });
  });

  it.each([
    ['{', 400, 'VALIDATION_ERROR'],
    ['{}', 500, 'INTERNAL_ERROR'],
  ])('distingue el JSON de entrada %s de un error sintáctico interno', async (body, status, code) => {
    vi.mocked(authenticateUser).mockResolvedValue({ user: mockUser } as never);
    if (status === 500) vi.mocked(VentaMutationService.create).mockRejectedValueOnce(new SyntaxError('error interno'));
    const response = await POST(new NextRequest('http://localhost/api/mobile/v1/sales/create', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body,
    }));
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ code });
    if (status === 400) expect(VentaMutationService.create).not.toHaveBeenCalled();
  });

});
