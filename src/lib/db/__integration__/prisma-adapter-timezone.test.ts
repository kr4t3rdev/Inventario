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

  it('mantiene UTC incluso si la URL incluye opciones de sesión', async () => {
    const url = new URL(process.env.DATABASE_URL!);
    url.searchParams.set('options', '-c application_name=prisma7-test -c timezone=America/New_York');
    const prisma = createPrismaClient({ connectionString: url.toString() });
    try {
      const [result] = await prisma.$queryRaw<Array<{ zone: string; application: string }>>`
        SELECT current_setting('TimeZone') AS zone, current_setting('application_name') AS application
      `;
      expect(result.zone).toBe('UTC');
      expect(result.application).toBe('prisma7-test');
    } finally {
      await prisma.$disconnect();
    }
  });
});
