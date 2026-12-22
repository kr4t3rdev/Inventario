import type { Prisma } from '@/generated/prisma/client';

/** Excluye referencias ajenas sin descartar por defecto una merma legacy sin almacén. */
export function filtroMermaLectura(tenantId: string) {
	return { tenantId, producto: { tenantId }, OR: [{ almacenId: null }, { almacen: { tenantId } }] } satisfies Prisma.MermaWhereInput;
}
