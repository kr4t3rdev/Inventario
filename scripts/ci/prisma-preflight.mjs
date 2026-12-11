import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CLIENT_PATH = ['src', 'generated', 'prisma', 'index.js'];
const MARKER_PATH = ['src', 'generated', 'prisma', '.preflight-fingerprint.json'];
const FINGERPRINT_FILES = [
  'prisma/schema.prisma',
  'node_modules/prisma/package.json',
  'node_modules/@prisma/client/package.json',
];

/**
 * @description Ejecuta el generador oficial de Prisma desde la raíz del proyecto.
 * @param {string} root Raíz del proyecto.
 * @returns {void} Lanza un error si Prisma no se genera correctamente.
 */
function runPrismaGenerate(root) {
  const command = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
  const result = spawnSync(command, ['exec', 'prisma', 'generate'], {
    cwd: root,
    stdio: 'inherit',
  });

  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Prisma generate terminó con código ${result.status ?? 'desconocido'}.`);
  }
}

/**
 * @description Garantiza que el cliente Prisma generado corresponda al schema y a las versiones instaladas.
 * @param {{ root?: string, generate?: (root: string) => void }} options Opciones de ejecución.
 * @returns {{ generated: boolean, fingerprint: string }} Resultado del preflight.
 */
export function ensurePrismaGenerated({
  root = PROJECT_ROOT,
  generate = runPrismaGenerate,
} = {}) {
  const clientPath = join(root, ...CLIENT_PATH);
  const markerPath = join(root, ...MARKER_PATH);

  const hash = createHash('sha256');
  for (const file of FINGERPRINT_FILES) {
    hash.update(file);
    hash.update('\0');
    hash.update(readFileSync(join(root, ...file.split('/'))));
    hash.update('\0');
  }
  const fingerprint = hash.digest('hex');

  let storedFingerprint;
  try {
    const marker = JSON.parse(readFileSync(markerPath, 'utf8'));
    storedFingerprint = typeof marker?.fingerprint === 'string' ? marker.fingerprint : undefined;
  } catch {
    storedFingerprint = undefined;
  }

  if (existsSync(clientPath) && storedFingerprint === fingerprint) {
    return { generated: false, fingerprint };
  }

  generate(root);
  if (!existsSync(clientPath)) {
    throw new Error('Prisma generate no produjo el cliente generado esperado.');
  }
  writeFileSync(markerPath, `${JSON.stringify({ fingerprint }, null, 2)}\n`);
  return { generated: true, fingerprint };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = ensurePrismaGenerated();
  const message = result.generated
    ? 'Prisma Client generado correctamente.'
    : 'Prisma Client vigente; regeneración omitida.';
  console.log(message);
}
