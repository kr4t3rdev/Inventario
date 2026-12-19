import type { Prisma } from '@/generated/prisma/client';

/** Lee el importe aplicado por liquidación externa contabilizada antes del corte. */
export async function readExternalSettlementLedgerAtCutoff(
  tx: Pick<Prisma.TransactionClient, 'asiento' | 'cuentaRolTenant'>,
  tenantId: string,
  corteExclusivo: Date,
): Promise<Map<string, { importe: string; fecha: Date }>> {
  const kinds = [
    { tipo: 'CXC', origin: 'cobro_cxc_externo', rol: 'CXC_CLIENTES' },
    { tipo: 'CXP', origin: 'pago_cxp_externo', rol: 'CXP_PROVEEDORES' },
  ] as const;
  const result = new Map<string, { importe: string; fecha: Date }>();
  for (const { tipo, origin, rol } of kinds) {
    const entries = await tx.asiento.findMany({
      where: { tenantId, origenTipo: origin, fecha: { lt: corteExclusivo } },
      select: {
        origenId: true, estado: true, fecha: true,
        lineas: { where: { tenantId }, select: { cuentaId: true, debe: true, haber: true } },
      },
    });
    if (entries.length === 0) continue;
    const account = await tx.cuentaRolTenant.findUnique({
      where: { tenantId_rol: { tenantId, rol } }, select: { cuentaId: true },
    });
    for (const entry of entries) {
      const lines = entry.lineas.filter(({ cuentaId }) => cuentaId === account?.cuentaId);
      const key = `${tipo}:${entry.origenId}`;
      if (!entry.origenId || entry.estado !== 'CONTABILIZADO' ||
        lines.length !== 1 || result.has(key)) {
        throw new Error('Liquidación externa sin asiento verificable al corte');
      }
      const [line] = lines;
      const amount = tipo === 'CXC' ? line.haber.minus(line.debe) : line.debe.minus(line.haber);
      if (!amount.gt(0)) throw new Error('Liquidación externa sin importe aplicado verificable');
      result.set(key, { importe: amount.toFixed(), fecha: entry.fecha });
    }
  }
  return result;
}
