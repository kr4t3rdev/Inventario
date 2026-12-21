import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { assertDisposableDatabase } from '../../../../scripts/ci/disposable-database.mjs';

assertDisposableDatabase(process.env);

it('persiste y lee denominaciones de CUP al consultar el turno de caja', async () => {
  const rollback = Error('rollback de fixture de arqueo');
  const label = `arqueo-fixture-${randomUUID()}`;

  await expect(prisma.$transaction(async (tx) => {
    const { tenantId } = await tx.tenant.create({ data: { nombre: label } });
    const { pvId: puntoDeVentaId } = await tx.puntoDeVenta.create({
      data: { tenantId, nombre: label },
    });
    const { id: turnoId } = await tx.turnoPuntoVenta.create({ data: { tenantId, puntoDeVentaId } });
    const arqueo = await tx.arqueoCaja.create({ data: { tenantId, puntoDeVentaId, turnoId } });
    expect(arqueo).toMatchObject({ billetes10Cup: 0, billetes5Cup: 0, billetes1Cup: 0 });

    const turno = await tx.turnoPuntoVenta.findUnique({
      where: { id: turnoId },
      include: { arqueos: true },
    });
    expect(turno?.arqueos).toHaveLength(1);
    expect(turno?.arqueos[0]).toMatchObject({ billetes10Cup: 0, billetes5Cup: 0, billetes1Cup: 0 });
    throw rollback;
  })).rejects.toBe(rollback);
});
