// @ts-check
//
// Opt-in preview migration runner.
//
// Ejecuta `prisma migrate deploy` durante el build de Vercel Preview para
// inicializar una base de staging aislada. NO usar `prisma db push`: las
// migraciones Better Auth crean triggers sobre "User" y "Account" que db push
// no preserva.
//
// Seguridad:
//   - Solo corre cuando VERCEL_PREVIEW_DB_MIGRATE === "1" (opt-in explícito).
//   - Exige VERCEL === "1" y VERCEL_ENV === "preview" (nunca producción).
//   - Exige que el host de la conexión directa coincida con el host esperado
//     (PREVIEW_EXPECTED_DB_HOST), para no tocar otra base por accidente.
//   - Solo usa el endpoint sin pooling: Prisma Migrate no soporta el pooler.
//   - Nunca imprime credenciales ni la URL de conexión.
//
// Fuentes admitidas para la URL directa (en este orden):
//   1. DIRECT_URL, si está definida.
//   2. Las variables de la integración Neon (PGHOST_UNPOOLED, PGUSER,
//      PGPASSWORD, PGDATABASE y alias POSTGRES_*).

import { spawnSync } from "node:child_process";

const REQUIRED_HOST_SUFFIX = ".neon.tech";

/**
 * Indica si un hostname pertenece a Neon.
 * @param {string | undefined} host
 * @returns {boolean}
 */
function isNeonHost(host) {
  return typeof host === "string" && host.endsWith(REQUIRED_HOST_SUFFIX);
}

/**
 * Devuelve el primer valor definido entre varios alias de variables.
 * @param {string[]} names
 * @returns {string | undefined}
 */
function firstEnv(names) {
  for (const name of names) {
    const value = process.env[name];
    if (value) return value;
  }
  return undefined;
}

/**
 * Construye una URL de conexión PostgreSQL directa a partir de partes.
 * @param {{host: string, user: string, password: string, database: string}} parts
 * @returns {string}
 */
function buildConnectionString(parts) {
  const user = encodeURIComponent(parts.user);
  const password = encodeURIComponent(parts.password);
  return `postgresql://${user}:${password}@${parts.host}/${parts.database}?sslmode=require`;
}

const enabled = process.env.VERCEL_PREVIEW_DB_MIGRATE === "1";
if (!enabled) {
  console.log(
    "[migrate-deploy] Omitido: VERCEL_PREVIEW_DB_MIGRATE no es '1' (opt-in requerido).",
  );
  process.exit(0);
}

if (process.env.VERCEL !== "1") {
  console.error("[migrate-deploy] Abortado: solo debe ejecutarse en Vercel (VERCEL=1).");
  process.exit(1);
}

const vercelEnv = process.env.VERCEL_ENV;
if (vercelEnv !== "preview") {
  console.error(
    `[migrate-deploy] Abortado: VERCEL_ENV='${vercelEnv}' no es 'preview' (nunca producción).`,
  );
  process.exit(1);
}

const expectedHost = process.env.PREVIEW_EXPECTED_DB_HOST;
if (!expectedHost) {
  console.error(
    "[migrate-deploy] Abortado: PREVIEW_EXPECTED_DB_HOST no está definido (host Neon esperado).",
  );
  process.exit(1);
}

// Resuelve la URL directa (sin pooling).
let directUrl = process.env.DIRECT_URL;
if (!directUrl) {
  const host = firstEnv(["PGHOST_UNPOOLED", "POSTGRES_HOST_UNPOOLED"]);
  const user = firstEnv(["PGUSER", "POSTGRES_USER"]);
  const password = firstEnv(["PGPASSWORD", "POSTGRES_PASSWORD"]);
  const database = firstEnv(["PGDATABASE", "POSTGRES_DATABASE"]);

  if (host && user && password && database) {
    directUrl = buildConnectionString({ host, user, password, database });
    console.log("[migrate-deploy] URL directa reconstruida desde variables de Neon.");
  }
}

if (!directUrl) {
  console.error(
    "[migrate-deploy] Abortado: no se pudo determinar la URL directa (DIRECT_URL ausente y variables Neon incompletas).",
  );
  process.exit(1);
}

let parsed;
try {
  parsed = new URL(directUrl);
} catch {
  console.error("[migrate-deploy] Abortado: la URL directa no es una URL válida.");
  process.exit(1);
}

const host = parsed.hostname;
if (host !== expectedHost || !isNeonHost(host)) {
  console.error(
    `[migrate-deploy] Abortado: host de la conexión directa ('${host}') no coincide con el host Neon esperado ('${expectedHost}').`,
  );
  process.exit(1);
}

console.log(`[migrate-deploy] Host verificado: '${host}'. Aplicando migraciones...`);

// Prisma Migrate requiere una conexión sin pooling: se pasa la URL directa
// como DATABASE_URL solo durante este comando (el runtime usa la pooled).
const migrationEnv = {
  ...process.env,
  DATABASE_URL: directUrl,
  DIRECT_URL: directUrl,
};

const result = spawnSync(
  "node_modules/.bin/prisma",
  ["migrate", "deploy"],
  {
    stdio: "inherit",
    env: migrationEnv,
    shell: false,
  },
);

if (result.error) {
  console.error("[migrate-deploy] Error al lanzar prisma:", result.error.message);
  process.exit(1);
}

if (result.status !== 0) {
  console.error(`[migrate-deploy] prisma migrate deploy falló con código ${result.status}.`);
  process.exit(result.status ?? 1);
}

console.log("[migrate-deploy] Migraciones aplicadas correctamente.");
