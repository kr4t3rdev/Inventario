import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CLIENT_ROOT = ['src', 'generated', 'prisma'];
const REQUIRED_CLIENT_FILES = ['client.ts', 'internal/class.ts'];
const MARKER_PATH = ['src', 'generated', 'prisma', '.preflight-fingerprint.json'];
const FINGERPRINT_FILES = [
  'prisma/schema.prisma',
  'prisma.config.ts',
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
  const hasCompleteClient = () => REQUIRED_CLIENT_FILES.every(file => {
    const info = statSync(join(root, ...CLIENT_ROOT, file), { throwIfNoEntry: false });
    return info?.isFile() && info.size > 0;
  });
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

  if (hasCompleteClient() && storedFingerprint === fingerprint) {
    return { generated: false, fingerprint };
  }

  generate(root);
  if (!hasCompleteClient()) {
    throw new Error('Prisma generate no produjo un cliente completo.');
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
