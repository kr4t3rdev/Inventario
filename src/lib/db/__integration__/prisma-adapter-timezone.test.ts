import { describe, expect, it } from 'vitest';
import { createPrismaClient } from '../create-prisma-client';

describe('zona horaria de conexiones Prisma', () => {
  it('interpreta el instante PostgreSQL sin desplazamiento respecto al reloj UTC', async () => {
    const prisma = createPrismaClient();
    try {
      const before = Date.now();
      const [result] = await prisma.$queryRaw<Array<{ instant: Date }>>`
        SELECT clock_timestamp() AS instant
      `;
      const after = Date.now();
      expect(result.instant.getTime()).toBeGreaterThanOrEqual(before - 1000);
      expect(result.instant.getTime()).toBeLessThanOrEqual(after + 1000);
    } finally {
      await prisma.$disconnect();
    }
  });
});
