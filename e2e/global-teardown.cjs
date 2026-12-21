/**
 * @description Playwright globalTeardown: elimina las fixtures creadas por globalSetup.
 */
require('tsx/cjs');

const { execFile } = require('node:child_process');
const { access, mkdir, readFile, rm, writeFile } = require('node:fs/promises');
const { resolve } = require('node:path');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);

/**
 * @description Conserva el manifiesto por solicitud explícita o ejecuta la limpieza protegida.
 * @param {import('@playwright/test').FullConfig} config - Configuración de la corrida.
 * @returns {Promise<void>} Termina al conservar o limpiar las fixtures.
 */
async function globalTeardown(config) {
  const E2E_FIXTURE_MANIFEST = resolve(config.rootDir, '../test-results/e2e-fixture-ownership.json');
  try {
    await access(E2E_FIXTURE_MANIFEST);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  if (process.env.E2E_RETAIN_FIXTURES === '1') {
    const data = await readFile(E2E_FIXTURE_MANIFEST, 'utf8');
    const { tenantId } = JSON.parse(data);
    if (typeof tenantId !== 'string' || !/^e2e-[a-f0-9-]{36}$/.test(tenantId)) {
      throw new Error('Identificador de corrida E2E inválido.');
    }
    const directory = resolve(config.rootDir, 'artifacts');
    await mkdir(directory, { recursive: true });
    await writeFile(resolve(directory, `${tenantId}.json`), data, { flag: 'wx', mode: 0o600 });
    console.log('[E2E] Fixtures conservadas; manifiesto guardado en e2e/artifacts.');
    return;
  }
  await execFileAsync(
    process.execPath,
    ['--import', 'tsx', 'scripts/e2e-seed-runner.mjs'],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        E2E_SEED_COMMAND: 'cleanup',
        E2E_SEED_OUTPUT: E2E_FIXTURE_MANIFEST,
      },
      maxBuffer: 10 * 1024 * 1024,
    },
  );
  await rm(E2E_FIXTURE_MANIFEST, { force: true });
  console.log('[E2E] Limpieza de fixtures verificada.');
}

module.exports = globalTeardown;
