import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Prisma } from '@/generated/prisma/client';
import { runWithTenantContext } from '@/lib/db/tenant-context';
import { retenerEventosCompra } from '../services/outbox-compra';
import { retenerEventoLealtad } from '../services/outbox-lealtad';

vi.mock('../services/outbox-lealtad', () => ({ retenerEventoLealtad: vi.fn() }));
const compra = { tenantId: 't-1', ventaId: 'v-1', clienteId: 'c-1' };
const fechaVenta = new Date('2026-12-01T00:00:00Z');
const fechaPuntos = new Date('2026-12-01T00:00:01Z');
const fechaCupon = new Date('2026-12-01T00:00:02Z');

function fixture() {
  const venta = { findFirst: vi.fn().mockResolvedValue({
    clienteId: 'c-1', total: 450, costoVentaFecha: fechaVenta, createdAt: new Date(0),
  }) };
  const historialPuntos = { findFirst: vi.fn().mockResolvedValue({
    puntos: 4, createdAt: fechaPuntos,
  }) };
  const cuponUso = { findMany: vi.fn().mockResolvedValue([{
    usoId: 'u-1', descuentoAplicado: 50, createdAt: fechaCupon,
  }]) };
  return { venta, historialPuntos, cuponUso, tx: { venta, historialPuntos, cuponUso } as unknown as Prisma.TransactionClient };
}
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });

describe('captura de eventos de compra, desactivada por defecto', () => {
  it.each([undefined, 'false', '1', 'TRUE'])('no captura con flag %s', async (flag) => {
    vi.stubEnv('CRM_LOYALTY_OUTBOX_ENABLED', flag);
    const { tx, venta } = fixture();
    await runWithTenantContext('t-1', () => retenerEventosCompra(tx, compra, true));
    expect(venta.findFirst).not.toHaveBeenCalled();
    expect(retenerEventoLealtad).not.toHaveBeenCalled();
  });

  it('ni autorización ausente ni venta anónima hacen escrituras', async () => {
    vi.stubEnv('CRM_LOYALTY_OUTBOX_ENABLED', 'true');
    const { tx, venta } = fixture();
    await retenerEventosCompra(tx, compra, false);
    await retenerEventosCompra(tx, { ...compra, clienteId: null }, true);
    await expect(retenerEventosCompra(tx, compra, true)).rejects.toThrow();
    await expect(runWithTenantContext('t-2', () => retenerEventosCompra(tx, compra, true))).rejects.toThrow();
    expect(venta.findFirst).not.toHaveBeenCalled();
    expect(retenerEventoLealtad).not.toHaveBeenCalled();
  });

  it('lee importes y fechas persistidas bajo tenant y retiene compra, puntos y cupón', async () => {
    vi.stubEnv('CRM_LOYALTY_OUTBOX_ENABLED', 'true');
    const { tx, venta, historialPuntos, cuponUso } = fixture();
    await runWithTenantContext('t-1', () => retenerEventosCompra(tx, compra, true));
    expect(venta.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 't-1', ventaId: 'v-1', clienteId: 'c-1', deletedAt: null,
        estado: { in: ['ENTREGADA', 'FACTURADA'] }, cliente: { tenantId: 't-1' } },
    }));
    expect(historialPuntos.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 't-1', clienteId: 'c-1', referenciaId: 'v-1', tipo: 'COMPRA',
        idempotenciaKey: 'COMPRA-v-1', puntos: { gt: 0 } },
    }));
    expect(cuponUso.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 't-1', ventaId: 'v-1', clienteId: 'c-1' },
    }));
    const base = { tenantId: 't-1', clienteId: 'c-1' };
    expect(retenerEventoLealtad).toHaveBeenCalledTimes(3);
    expect(retenerEventoLealtad).toHaveBeenCalledWith(tx, {
      ...base, tipo: 'COMPRA_COMPLETADA', referenciaId: 'v-1', datos: { totalCentavos: 450 }, ahora: fechaVenta,
    });
    expect(retenerEventoLealtad).toHaveBeenCalledWith(tx, {
      ...base, tipo: 'puntos_acumulados', referenciaId: 'v-1', datos: { puntos: 4 }, ahora: fechaPuntos,
    });
    expect(retenerEventoLealtad).toHaveBeenCalledWith(tx, {
      ...base, tipo: 'cupon_redimido', referenciaId: 'u-1', datos: { descuentoCentavos: 50 }, ahora: fechaCupon,
    });
  });

  it('no inventa puntos/cupón y rechaza una venta inválida o error del escritor', async () => {
    vi.stubEnv('CRM_LOYALTY_OUTBOX_ENABLED', 'true');
    const { tx, venta, historialPuntos, cuponUso } = fixture();
    historialPuntos.findFirst.mockResolvedValue(null);
    cuponUso.findMany.mockResolvedValue([]);
    await runWithTenantContext('t-1', () => retenerEventosCompra(tx, compra, true));
    expect(retenerEventoLealtad).toHaveBeenCalledTimes(1);
    venta.findFirst.mockResolvedValueOnce(null);
    await expect(runWithTenantContext('t-1', () => retenerEventosCompra(tx, compra, true))).rejects.toThrow();
    vi.mocked(retenerEventoLealtad).mockRejectedValueOnce(new Error('outbox falla'));
    await expect(runWithTenantContext('t-1', () => retenerEventosCompra(tx, compra, true))).rejects.toThrow('outbox falla');
  });
});

it('cashback solo retiene recompensa de movimiento acreditado, no descuento cero', async () => {
  vi.stubEnv('CRM_LOYALTY_OUTBOX_ENABLED', 'true');
  const { tx, historialPuntos, cuponUso } = fixture();
  cuponUso.findMany.mockResolvedValue([{ usoId: 'u-1', descuentoAplicado: 0, createdAt: fechaCupon,
    cashbackProgramaId: 'p-1', cashbackPuntos: 100, cashbackMoneda: 'CUP', cashbackRecompensaCentavos: 50 }]);
  historialPuntos.findFirst.mockResolvedValueOnce({ puntos: 4, createdAt: fechaPuntos })
    .mockResolvedValueOnce({ historialId: 'cash-mov', puntos: 100, createdAt: fechaPuntos });
  await runWithTenantContext('t-1', () => retenerEventosCompra(tx, compra, true));
  expect(historialPuntos.findFirst).toHaveBeenCalledWith(expect.objectContaining({
    where: { tenantId: 't-1', clienteId: 'c-1', programaId: 'p-1', tipo: 'CASHBACK',
      referenciaId: 'u-1', idempotenciaKey: 'CASHBACK-u-1', puntos: 100 },
  }));
  expect(retenerEventoLealtad).toHaveBeenCalledWith(tx, {
    tenantId: 't-1', clienteId: 'c-1', tipo: 'cashback_acumulado', referenciaId: 'cash-mov',
    datos: { puntos: 100, recompensaCentavos: 50, moneda: 'CUP' }, ahora: fechaPuntos,
  });
  expect(vi.mocked(retenerEventoLealtad).mock.calls.map(c => c[1].tipo)).not.toContain('cupon_redimido');
});

it('no inventa recompensa si snapshot no tiene acreditación comprobada', async () => {
  vi.stubEnv('CRM_LOYALTY_OUTBOX_ENABLED', 'true');
  const { tx, historialPuntos, cuponUso } = fixture();
  cuponUso.findMany.mockResolvedValue([{ usoId: 'u-1', descuentoAplicado: 0, createdAt: fechaCupon,
    cashbackProgramaId: 'p-1', cashbackPuntos: 100, cashbackMoneda: 'CUP', cashbackRecompensaCentavos: 50 }]);
  historialPuntos.findFirst.mockResolvedValue(null);
  await expect(runWithTenantContext('t-1', () => retenerEventosCompra(tx, compra, true))).rejects.toThrow('Cashback');
  expect(vi.mocked(retenerEventoLealtad).mock.calls.map(c => c[1].tipo)).not.toContain('cashback_acumulado');
});
