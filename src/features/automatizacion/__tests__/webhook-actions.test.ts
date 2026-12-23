import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getCurrentUser } from '@/lib/server-actions/get-current-user';
import { createWebhookAction, getWebhooksAction } from '../actions';

vi.mock('@/lib/server-actions/get-current-user');
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const { webhook } = vi.hoisted(() => ({ webhook: { create: vi.fn(), findMany: vi.fn() } }));
vi.mock('@/lib/prisma', () => ({ prisma: { webhookLealtad: webhook } }));
const actor = {
  userId: 'u-1', tenantId: 't-1', role: 'regularUser', isActive: true,
  planFeatures: { 'automatizacion-webhooks': true },
  permissions: new Set(['operaciones.clientes.gestionar']),
};
const datos = { url: 'https://example.invalid/hook', eventos: ['puntos_acumulados'],
  secreto: 'clave-sintetica', activo: true };
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getCurrentUser).mockResolvedValue(actor as never);
  webhook.create.mockResolvedValue({ ...datos, webhookId: 'w-1', tenantId: 't-1' });
  webhook.findMany.mockResolvedValue([{ ...datos, webhookId: 'w-1', tenantId: 't-1',
    url: 'https://usuario:clave@example.invalid/token-privado?key=privado',
    ultimoEstado: 'error con credencial privada', createdAt: new Date(0), updatedAt: new Date(0) }]);
});
describe('frontera de configuración de webhooks', () => {
  it('rechaza guardar destinos o claves nuevas mientras D4 no esté aprobado', async () => {
    expect(await createWebhookAction(datos)).toMatchObject({
      success: false, error: { code: 'FEATURE_DISABLED' },
    });
    expect(webhook.create).not.toHaveBeenCalled();
  });

  it('lista solo metadata del tenant y no devuelve secretos ni rutas privadas', async () => {
    const res = await getWebhooksAction();
    expect(res).toMatchObject({ success: true, data: [{
      webhookId: 'w-1', tenantId: 't-1', url: 'https://example.invalid',
      activo: true, entregaHabilitada: false,
    }] });
    expect(webhook.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 't-1' },
      select: expect.objectContaining({ webhookId: true, url: true }),
    }));
    const texto = JSON.stringify(res);
    for (const secreto of ['secreto', 'clave-sintetica', 'token-privado', 'key=privado', 'credencial privada']) {
      expect(texto).not.toContain(secreto);
    }
    expect(webhook.findMany.mock.calls[0][0].select.secreto).toBeUndefined();
  });

  it('entitlement sin permiso no autoriza consultar configuraciones', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue({ ...actor, permissions: new Set() } as never);
    expect(await getWebhooksAction()).toMatchObject({ success: false, error: { code: 'FORBIDDEN' } });
    expect(webhook.findMany).not.toHaveBeenCalled();
  });
});
