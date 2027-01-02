// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { dumpGlobalPostgres } from '../storage/pg-dump-global'

const url = 'postgresql://qa:synthetic%40password@db.example.invalid:5433/tcp_test?schema=public&sslmode=require'
const dump = Buffer.from('PGDMPsynthetic')

describe('native global dump process contract', () => {
  it('uses a bounded custom dump, credentials only in isolated child environment', async () => {
    const run = vi.fn(async (_file: string, _args: string[], _options: unknown) => ({ stdout: dump }))
    const signal = new AbortController().signal
    expect(await dumpGlobalPostgres(url, signal, run)).toEqual(dump)
    expect(run).toHaveBeenCalledWith('/usr/lib/postgresql/17/bin/pg_dump',
      ['--format=custom', '--no-password', '--lock-wait-timeout=30s'],
      expect.objectContaining({ encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, timeout: 90_000, signal,
        killSignal: 'SIGKILL', env: {
          NODE_ENV: 'production', PATH: '/usr/bin:/bin', LC_ALL: 'C', PGHOST: 'db.example.invalid', PGPORT: '5433',
          PGDATABASE: 'tcp_test', PGUSER: 'qa', PGPASSWORD: 'synthetic@password',
          PGSSLMODE: 'require', PGCONNECT_TIMEOUT: '10',
        } }))
    expect(JSON.stringify(run.mock.calls[0].slice(0, 2))).not.toContain('synthetic')
  })

  it.each(['', 'https://qa:pw@host/db', 'postgresql://qa@host/db',
    url + '&pgbouncer=true', url + '&sslmode=disable', url.replace('schema=public', 'schema=other')])(
    'rejects invalid or ambiguous connections before spawning', async invalid => {
      const run = vi.fn()
      await expect(dumpGlobalPostgres(invalid, undefined, run)).rejects.toThrow('Invalid native backup connection')
      expect(run).not.toHaveBeenCalled()
    })

  it('rejects invalid output and hides child process details', async () => {
    await expect(dumpGlobalPostgres(url, undefined, vi.fn().mockResolvedValue({ stdout: Buffer.from('invalid') })))
      .rejects.toMatchObject({ phase: 'export', reason: 'invalid_format' })
    const failure = Object.assign(new Error('secret stderr and connection'), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' })
    await expect(dumpGlobalPostgres(url, undefined, vi.fn().mockRejectedValue(failure)))
      .rejects.toMatchObject({ message: 'Native PostgreSQL backup failed', phase: 'export', reason: 'size_limit' })
    await expect(dumpGlobalPostgres(url, undefined, vi.fn().mockRejectedValue(new Error('synthetic secret'))))
      .rejects.toMatchObject({ message: 'Native PostgreSQL backup failed', reason: 'failed' })
  })
})
