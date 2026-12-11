import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensurePrismaGenerated } from '../prisma-preflight.mjs';

const CLIENT_PATH = ['src', 'generated', 'prisma', 'index.js'];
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
  mkdirSync(join(root, 'src/generated/prisma'), { recursive: true });
  writeFileSync(join(root, 'prisma/schema.prisma'), 'model Example {}\n');
  writeFileSync(join(root, 'node_modules/prisma/package.json'), '{"version":"6.19.1"}');
  writeFileSync(join(root, 'node_modules/@prisma/client/package.json'), '{"version":"6.19.1"}');
  writeFileSync(join(root, ...CLIENT_PATH), 'generated\n');

  let generationCount = 0;
  return {
    root,
    generate: () => {
      generationCount += 1;
      writeFileSync(join(root, ...CLIENT_PATH), 'generated\n');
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
