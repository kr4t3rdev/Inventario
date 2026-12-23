import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensurePrismaGenerated } from '../prisma-preflight.mjs';

const CLIENT_PATH = ['src', 'generated', 'prisma', 'client.ts'];
const RUNTIME_PATH = ['src', 'generated', 'prisma', 'internal', 'class.ts'];
const MARKER_PATH = ['src', 'generated', 'prisma', '.preflight-fingerprint.json'];
const temporaryRoots: string[] = [];

/**
 * @description Crea un workspace mínimo con schema, versiones y cliente Prisma generado.
 * @returns {{ root: string, generate: () => void, generationCount: () => number }} Workspace y generador simulado.
 */
const createWorkspace = () => {
  const root = mkdtempSync(join(tmpdir(), 'tcp-prisma-preflight-'));
  temporaryRoots.push(root);
  mkdirSync(join(root, 'prisma'), { recursive: true });
  mkdirSync(join(root, 'node_modules/prisma'), { recursive: true });
  mkdirSync(join(root, 'node_modules/@prisma/client'), { recursive: true });
  mkdirSync(join(root, 'src/generated/prisma/internal'), { recursive: true });
  writeFileSync(join(root, 'prisma/schema.prisma'), 'model Example {}\n');
  writeFileSync(join(root, 'prisma.config.ts'), 'synthetic config\n');
  writeFileSync(join(root, 'node_modules/prisma/package.json'), '{"version":"7.10.1"}');
  writeFileSync(join(root, 'node_modules/@prisma/client/package.json'), '{"version":"7.10.1"}');
  writeFileSync(join(root, ...CLIENT_PATH), 'generated\n');

  let generationCount = 0;
  return {
    root,
    generate: () => {
      generationCount += 1;
      writeFileSync(join(root, ...CLIENT_PATH), 'generated\n');
      writeFileSync(join(root, ...RUNTIME_PATH), 'runtime\n');
    },
    generationCount: () => generationCount,
  };
};

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('Prisma preflight', () => {
  it('generates once and skips while schema, versions and client match', () => {
    const workspace = createWorkspace();

    const first = ensurePrismaGenerated({ root: workspace.root, generate: workspace.generate });
    const second = ensurePrismaGenerated({ root: workspace.root, generate: workspace.generate });

    expect(first.generated).toBe(true);
    expect(second.generated).toBe(false);
    expect(workspace.generationCount()).toBe(1);
    expect(first.fingerprint).toHaveLength(64);
  });

  it('regenerates the client when the schema changes', () => {
    const workspace = createWorkspace();

    ensurePrismaGenerated({ root: workspace.root, generate: workspace.generate });
    writeFileSync(join(workspace.root, 'prisma/schema.prisma'), 'model Example { id String }\n');
    ensurePrismaGenerated({ root: workspace.root, generate: workspace.generate });

    expect(workspace.generationCount()).toBe(2);
  });

  it('regenerates when Prisma configuration changes', () => {
    const workspace = createWorkspace();
    ensurePrismaGenerated(workspace);
    writeFileSync(join(workspace.root, 'prisma.config.ts'), 'changed config');
    expect(ensurePrismaGenerated(workspace).generated).toBe(true);
    expect(workspace.generationCount()).toBe(2);
  });

  it('repairs an incomplete cache even when the client and fingerprint still match', () => {
    const workspace = createWorkspace();
    ensurePrismaGenerated(workspace);
    rmSync(join(workspace.root, ...RUNTIME_PATH));

    expect(ensurePrismaGenerated(workspace).generated).toBe(true);
    expect(workspace.generationCount()).toBe(2);
    expect(ensurePrismaGenerated(workspace).generated).toBe(false);
  });

  it.each(['prisma', '@prisma/client'])('regenerates after changing %s', (dependency) => {
    const workspace = createWorkspace();
    ensurePrismaGenerated(workspace);
    writeFileSync(join(workspace.root, 'node_modules', dependency, 'package.json'), '{"version":"7.10.2"}');

    expect(ensurePrismaGenerated(workspace).generated).toBe(true);
    expect(workspace.generationCount()).toBe(2);
  });

  it('keeps the previous fingerprint when generation returns an incomplete client', () => {
    const workspace = createWorkspace();
    ensurePrismaGenerated(workspace);
    const marker = join(workspace.root, ...MARKER_PATH);
    const previous = readFileSync(marker, 'utf8');
    writeFileSync(join(workspace.root, 'prisma/schema.prisma'), 'model Changed {}\n');
    rmSync(join(workspace.root, ...RUNTIME_PATH));

    expect(() => ensurePrismaGenerated({ root: workspace.root, generate: () => {} })).toThrow();
    expect(readFileSync(marker, 'utf8')).toBe(previous);
  });

  it('recovers from a corrupted fingerprint marker', () => {
    const workspace = createWorkspace();

    writeFileSync(join(workspace.root, ...MARKER_PATH), '{invalid');
    const result = ensurePrismaGenerated({
      root: workspace.root,
      generate: workspace.generate,
    });

    expect(result.generated).toBe(true);
    expect(workspace.generationCount()).toBe(1);
  });
});
