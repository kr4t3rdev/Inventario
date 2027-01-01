import { execFile, type ExecFileOptionsWithBufferEncoding } from 'node:child_process'
import { promisify } from 'node:util'
import { PrivateBackupDiagnosticError } from './private-backup-writer'

const MAX_DUMP = 64 * 1024 * 1024
const runDump = promisify(execFile)
type RunDump = (file: string, args: string[], options: ExecFileOptionsWithBufferEncoding) => Promise<{ stdout: Buffer }>

function connectionEnv(databaseUrl: string): NodeJS.ProcessEnv {
  try {
    const url = new URL(databaseUrl)
    const keys = Array.from(url.searchParams.keys())
    const sslMode = url.searchParams.get('sslmode') ?? 'prefer'
    const host = url.hostname.replace(/^\[|\]$/g, '')
    const user = decodeURIComponent(url.username)
    const password = decodeURIComponent(url.password)
    const database = decodeURIComponent(url.pathname.slice(1))
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || url.hash ||
        !/^[A-Za-z0-9.:-]+$/.test(host) || !/^[A-Za-z0-9_.-]+$/.test(user) ||
        !/^[A-Za-z0-9_.-]+$/.test(database) || !password || password.includes('\0') ||
        new Set(keys).size !== keys.length ||
        keys.some(key => !['schema', 'sslmode', 'connection_limit', 'pool_timeout', 'connect_timeout'].includes(key)) ||
        (url.searchParams.has('schema') && url.searchParams.get('schema') !== 'public') ||
        !['disable', 'allow', 'prefer', 'require', 'verify-ca', 'verify-full'].includes(sslMode)) {
      throw new Error()
    }
    // Preserve the database and TLS choice, not Prisma pool parameters or ambient secrets.
    return { NODE_ENV: 'production', PATH: '/usr/bin:/bin', LC_ALL: 'C', PGHOST: host, PGPORT: url.port || '5432',
      PGDATABASE: database, PGUSER: user, PGPASSWORD: password, PGSSLMODE: sslMode, PGCONNECT_TIMEOUT: '10' }
  } catch {
    throw new PrivateBackupDiagnosticError('Invalid native backup connection', 'export', 'invalid_input')
  }
}

/** Bounded native snapshot of one database. Never pass credentials as argv or retain stderr. */
export async function dumpGlobalPostgres(
  databaseUrl: string, signal?: AbortSignal, execute: RunDump = runDump,
): Promise<Buffer> {
  const env = connectionEnv(databaseUrl)
  let dump: Buffer
  try {
    const result = await execute('/usr/lib/postgresql/17/bin/pg_dump',
      ['--format=custom', '--no-password', '--lock-wait-timeout=30s'],
      { env, signal, encoding: 'buffer', maxBuffer: MAX_DUMP, timeout: 90_000, killSignal: 'SIGKILL' })
    dump = result.stdout
  } catch (error) {
    const failure = error as { code?: unknown; killed?: boolean }
    const reason = failure?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? 'size_limit' :
      failure?.killed ? 'timeout' : 'failed'
    throw new PrivateBackupDiagnosticError('Native PostgreSQL backup failed', 'export', reason)
  }
  if (!Buffer.isBuffer(dump) || dump.length <= 5 || !dump.subarray(0, 5).equals(Buffer.from('PGDMP'))) {
    throw new PrivateBackupDiagnosticError('Invalid native PostgreSQL archive', 'export', 'invalid_format')
  }
  if (dump.length > MAX_DUMP) throw new PrivateBackupDiagnosticError('Native PostgreSQL backup failed', 'export', 'size_limit')
  return dump
}
