import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

describe('contrato de Prisma 7 en runtime', () => {
  it('conserva la configuración de Prisma en la imagen de ejecución', () => {
    const dockerfile = readFileSync('Dockerfile', 'utf8');
    expect(dockerfile).toMatch(/COPY --from=builder \/app\/prisma\.config\.ts \/app\/prisma\.config\.ts/);
    expect(dockerfile).not.toMatch(/RUN rm -f \/app\/prisma\.config\.ts/);
  });

  it.each([
    'prisma/scripts/seed-horario-test.ts',
    'scripts/ops/backfill-venta-costo-fecha.ts',
    'scripts/ops/seed-ct1-gate-test-actors.ts',
    'src/features/contabilidad/__integration__/historical-bank-draft-postgres.test.ts',
  ])('%s utiliza la factoría con adaptador', (path) => {
    const source = readFileSync(path, 'utf8');
    expect(source).toContain('createPrismaClient(');
    expect(source).not.toMatch(/new PrismaClient\s*\(/);
  });

  it('el script de planes rechaza la ejecución si no hay URL de base de datos', () => {
    const env = { ...process.env };
    delete env.DATABASE_URL;
    delete env.DATABASE_PUBLIC_URL;
    const result = spawnSync('pnpm', ['exec', 'tsx', 'scripts/fix-plans-production.mjs'], {
      env,
      encoding: 'utf8',
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('DATABASE_URL o DATABASE_PUBLIC_URL es requerida');
  });

  it('carga el script de secuencia sin fallar por el import ESM', () => {
    const result = spawnSync('pnpm', ['exec', 'tsx', 'scripts/fix-mi-empresa-sequence.mjs'], {
      env: {
        ...process.env,
        DATABASE_URL: 'postgresql://test:test@127.0.0.1:5114/tcp_test_ci',
        DIRECT_URL: 'postgresql://test:test@127.0.0.1:5114/tcp_test_ci',
      },
      encoding: 'utf8',
      timeout: 15_000,
    });
    expect(result.stdout).toContain('[fix-mi-empresa-sequence] Iniciando');
    expect(result.stderr).not.toContain('does not provide an export');
  });
});
