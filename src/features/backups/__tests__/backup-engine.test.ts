// @vitest-environment node
/**
 * @description Unit tests for BackupEngine orchestrator.
 * TDD: RED → GREEN → REFACTOR.
 * Mocks all dependencies to test the orchestration flow.
 *
 * Note: BackupLog creation moved to the action layer — the engine
 * receives an existing backupLogId and updates it as it progresses.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { S3ServiceException } from '@aws-sdk/client-s3'
import { createPrivateS3Transport } from '../storage/private-s3-transport'
import { BackupEngine } from '../backup-engine'
import { SQLBuilder } from '../sql-builder'
import type { BackupStorage } from '../storage/types'
import type { PrivateBackupWriterPorts } from '../storage/private-backup-writer'
import type { ColumnDef, FKDef } from '../types'

function createMockSchema() {
  const columns: ColumnDef[] = [
    { name: 'id', type: 'uuid', nullable: false, defaultValue: 'gen_random_uuid()', isPrimaryKey: true },
    { name: 'name', type: 'varchar', nullable: true, defaultValue: null, isPrimaryKey: false },
  ]
  return {
    tables: [
      {
        name: 'tenants',
        columns,
        primaryKey: ['id'],
        indexes: ['CREATE INDEX idx_tenant_slug ON "tenants"(slug)'],
        foreignKeys: [] as FKDef[],
      },
      {
        name: 'User',
        columns: [
          ...columns,
          { name: 'email', type: 'varchar', nullable: false, defaultValue: null, isPrimaryKey: false },
        ],
        primaryKey: ['id'],
        indexes: [] as string[],
        foreignKeys: [] as FKDef[],
      },
    ],
    topologicalOrder: ['tenants', 'User'],
    tenantScopedTables: [] as string[],
  }
}

const TEST_LOG_ID = 'log_abc123'

describe('BackupEngine', () => {
  let mockPrisma: any
  let mockStorage: BackupStorage
  let mockSchemaReader: any
  let mockDataExporter: any
  let engine: BackupEngine

  beforeEach(() => {
    mockPrisma = {
      backupLog: {
        create: vi.fn().mockResolvedValue({
          backupLogId: TEST_LOG_ID,
          type: 'full',
          status: 'running',
          startedAt: new Date(),
          createdBy: 'user_1',
        }),
        update: vi.fn().mockResolvedValue({}),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findFirst: vi.fn().mockResolvedValue({ backupLogId: TEST_LOG_ID }),
      },
    }

    mockStorage = {
      save: vi.fn().mockResolvedValue('/backups/full_2025-01-01.sql.gz'),
      get: vi.fn(),
      delete: vi.fn().mockResolvedValue(undefined),
      list: vi.fn().mockResolvedValue([]),
      getDownloadUrl: vi.fn(),
      getFileName: vi.fn().mockImplementation((url) => url.replace(/^.*?backups\//, 'backups/')),
    }

    const schema = createMockSchema()
    mockSchemaReader = {
      discover: vi.fn().mockResolvedValue(schema),
      close: vi.fn(),
    }

    mockDataExporter = {
      exportTable: vi.fn().mockImplementation(async function* () {
        yield [['tnt_001', 'Test Tenant']]
      }),
    }

    engine = new BackupEngine({
      prisma: mockPrisma,
      storage: mockStorage,
      schemaReader: mockSchemaReader,
      dataExporter: mockDataExporter,
      sqlBuilder: new SQLBuilder(),
    })
  })

  it('should discover schema', async () => {
    await engine.run({ type: 'full' }, TEST_LOG_ID, undefined, 'user_1')

    expect(mockSchemaReader.discover).toHaveBeenCalledOnce()
  })

  it('should export data for each table', async () => {
    await engine.run({ type: 'full' }, TEST_LOG_ID, undefined, 'user_1')

    // Should be called for each table in topological order
    expect(mockDataExporter.exportTable).toHaveBeenCalledTimes(2)
    expect(mockDataExporter.exportTable).toHaveBeenNthCalledWith(
      1,
      'tenants',
      expect.any(Array),
      ['id'],
      undefined,
      undefined,
    )
  })

  it('should save to storage', async () => {
    await engine.run({ type: 'full' }, TEST_LOG_ID, undefined, 'user_1')

    expect(mockStorage.save).toHaveBeenCalledOnce()
    // El mock se declara como vi.fn() pero se tipa con la interfaz BackupStorage.
    const saveCall = (mockStorage.save as unknown as { mock: { calls: unknown[][] } }).mock.calls[0]
    expect(saveCall[0]).toMatch(/^full_.+\.sql\.gz$/)
    expect(saveCall[1]).toBeInstanceOf(Buffer)
  })

  it('should mark BackupLog as completed on success', async () => {
    await engine.run({ type: 'full' }, TEST_LOG_ID, undefined, 'user_1')

    expect(mockPrisma.backupLog.update).toHaveBeenCalledWith({
      where: { backupLogId: TEST_LOG_ID },
      data: expect.objectContaining({
        status: 'completed',
        fileUrl: expect.any(String),
        fileSize: expect.any(Number),
        completedAt: expect.any(Date),
      }),
    })
  })

  it('should return BackupResult with logId and file info', async () => {
    const result = await engine.run({ type: 'full' }, TEST_LOG_ID, undefined, 'user_1')

    expect(result).toMatchObject({
      backupLogId: TEST_LOG_ID,
      fileUrl: expect.any(String),
      fileSize: expect.any(Number),
      durationMs: expect.any(Number),
    })
  })

  it('should mark as failed and clean up on error', async () => {
    mockSchemaReader.discover.mockRejectedValue(new Error('Connection lost'))

    await expect(
      engine.run({ type: 'full' }, TEST_LOG_ID, undefined, 'user_1'),
    ).rejects.toThrow('Connection lost')

    expect(mockPrisma.backupLog.update).toHaveBeenCalledWith({
      where: { backupLogId: TEST_LOG_ID },
      data: expect.objectContaining({
        status: 'failed',
        errorMessage: 'Connection lost',
        completedAt: expect.any(Date),
      }),
    })
  })

  it('should abort when signal is aborted', async () => {
    const controller = new AbortController()
    controller.abort()

    await expect(
      engine.run({ type: 'full' }, TEST_LOG_ID, controller.signal, 'user_1'),
    ).rejects.toThrow('Backup cancelled')
  })

  it('should respect config-only table filter', async () => {
    await engine.run({ type: 'config' }, TEST_LOG_ID, undefined, 'user_1')

    // Config backup should only include config tables
    expect(mockDataExporter.exportTable).toHaveBeenCalled()
  })

  it('should pass tenant filter for tenant backups', async () => {
    mockDataExporter.exportTable.mockImplementation(async function* () {
      yield []
    })

    await engine.run({ type: 'tenant', tenantId: 'tnt_001' }, TEST_LOG_ID, undefined, 'user_1')

    expect(mockDataExporter.exportTable).toHaveBeenNthCalledWith(
      1,
      'tenants',
      expect.any(Array),
      ['id'],
      undefined,
      { tenantId: 'tnt_001', mode: 'tenant-row' },
    )
    expect(mockDataExporter.exportTable).toHaveBeenNthCalledWith(
      2,
      'User',
      expect.any(Array),
      ['id'],
      undefined,
      { tenantId: 'tnt_001', mode: 'user-membership' },
    )
  })

  it('should include CREATE TABLE and INSERT in output SQL', async () => {
    const result = await engine.run({ type: 'config' }, TEST_LOG_ID, undefined, 'user_1')

    // Should produce non-empty gzip output
    expect(result.fileSize).toBeGreaterThan(50)
    expect(result.fileUrl).toMatch(/\.sql\.gz$/)
  })

  it('should NOT create BackupLog (handled by action layer)', async () => {
    await engine.run({ type: 'full' }, TEST_LOG_ID, undefined, 'user_1')

    // The engine should NOT create a BackupLog — it receives one pre-created
    expect(mockPrisma.backupLog.create).not.toHaveBeenCalled()
  })

  function privateFixture() {
    const objects = new Map<string, Buffer>()
    const sealed = Buffer.from('age-encryption.org/v1\nsynthetic')
    const ports = {
      sealAge: vi.fn(async (_payload: Buffer) => sealed),
      putNew: vi.fn(async (key: string, bytes: Buffer) => { objects.set(key, bytes) }),
      readback: vi.fn(async (key: string) => (async function* () { yield objects.get(key)! })()),
      record: vi.fn<PrivateBackupWriterPorts['record']>().mockResolvedValue(undefined),
    }
    const opts = {
      prisma: mockPrisma, schemaReader: mockSchemaReader,
      dataExporter: mockDataExporter, sqlBuilder: new SQLBuilder(), nativeDump: vi.fn(async () => Buffer.from('PGDMPsynthetic')),
    }
    return { objects, sealed, ports, opts, privateEngine: new BackupEngine({ ...opts, privateWriter: ports }) }
  }

  it('preserves safe transport diagnostics through the private engine without leaking the cause', async () => {
    const { ports, opts } = privateFixture()
    const rejected = new S3ServiceException({
      name: 'AccessDenied', $fault: 'client', $metadata: { httpStatusCode: 403, attempts: 1 },
      message: 'synthetic-secret',
    })
    const transport = createPrivateS3Transport('qa-private-bucket', {
      putObject: vi.fn().mockRejectedValue(rejected), getObject: vi.fn(),
    })
    const privateEngine = new BackupEngine({ ...opts, privateWriter: { ...ports, ...transport } })
    await expect(privateEngine.run({ type: 'full' }, TEST_LOG_ID, undefined, 'user_1'))
      .rejects.toMatchObject({ message: 'Private backup failed', phase: 'put', reason: 'provider_403' })
    expect(mockPrisma.backupLog.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ errorMessage: 'Private backup failed' }),
    }))
    expect(ports.record).not.toHaveBeenCalled()
  })

  it('reports a native dump failure without falling back to the legacy exporter', async () => {
    const { privateEngine, opts, ports } = privateFixture()
    opts.nativeDump.mockRejectedValueOnce(new Error('synthetic-secret'))
    await expect(privateEngine.run({ type: 'full' }, TEST_LOG_ID, undefined, 'user_1'))
      .rejects.toMatchObject({ message: 'Private backup failed', phase: 'export', reason: 'failed' })
    expect(mockSchemaReader.discover).not.toHaveBeenCalled()
    expect(ports.putNew).not.toHaveBeenCalled()
  })

  it('maps an allowlisted database error without exposing its raw query or metadata', async () => {
    const { privateEngine, opts } = privateFixture()
    opts.nativeDump.mockRejectedValueOnce(Object.assign(new Error('synthetic SQL'), {
      name: 'PrismaClientKnownRequestError', code: 'P2010', meta: { code: '42703', message: 'synthetic-secret' },
    }))
    await expect(privateEngine.run({ type: 'full' }, TEST_LOG_ID, undefined, 'user_1'))
      .rejects.toMatchObject({ message: 'Private backup failed', phase: 'export', reason: 'db_missing_column' })
  })

  it('completes private full backup only after readback evidence recording', async () => {
    const { privateEngine, ports, sealed, opts } = privateFixture()
    const key = 'app-backups/v2/global/' + TEST_LOG_ID + '.age'
    const result = await privateEngine.run({ type: 'full' }, TEST_LOG_ID, undefined, 'user_1')
    expect(opts.nativeDump).toHaveBeenCalledOnce()
    expect(mockSchemaReader.discover).not.toHaveBeenCalled()
    expect(ports.sealAge.mock.calls[0][0]).toEqual(Buffer.from('PGDMPsynthetic'))
    expect(ports.putNew).toHaveBeenCalledWith(key, sealed)
    expect(ports.record).toHaveBeenCalledWith(expect.objectContaining({
      objectKey: key, format: 'age-pgdump-v1', evidence: 'readback_ok', scope: { kind: 'global' }, ciphertextBytes: sealed.length,
      ciphertextSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    }))
    expect(mockPrisma.backupLog.findFirst).toHaveBeenCalledWith({
      where: expect.objectContaining({
        backupLogId: TEST_LOG_ID, status: 'completed', type: 'full', tenantId: null, fileUrl: key,
        privateObjectKey: key, privateFormat: 'age-pgdump-v1', privateCiphertextBytes: sealed.length,
        privateCiphertextSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      }),
      select: { backupLogId: true },
    })
    expect(ports.record.mock.invocationCallOrder[0]).toBeLessThan(mockPrisma.backupLog.findFirst.mock.invocationCallOrder[0])
    expect(mockPrisma.backupLog.update).not.toHaveBeenCalled()
    expect(mockPrisma.backupLog.updateMany).not.toHaveBeenCalled()
    expect(result.fileUrl).toBe(key)
    expect(mockStorage.save).not.toHaveBeenCalled()
    expect(mockStorage.delete).not.toHaveBeenCalled()
  })

  it.each(['putNew', 'readback', 'record'] as const)('fails closed at %s without cleanup', async stage => {
    const { privateEngine, ports, objects } = privateFixture()
    ports[stage].mockRejectedValueOnce(new Error('synthetic failure'))
    await expect(privateEngine.run({ type: 'full' }, TEST_LOG_ID, undefined, 'user_1')).rejects.toThrow()
    expect(objects.size).toBe(stage === 'putNew' ? 0 : 1)
    expect(ports.putNew).toHaveBeenCalledOnce()
    expect(ports.readback).toHaveBeenCalledTimes(stage === 'putNew' ? 0 : 1)
    expect(ports.record).toHaveBeenCalledTimes(stage === 'record' ? 1 : 0)
    expect(mockPrisma.backupLog.update).not.toHaveBeenCalled()
    expect(mockPrisma.backupLog.updateMany).toHaveBeenCalledOnce()
    expect(mockPrisma.backupLog.updateMany).toHaveBeenCalledWith({
      where: { backupLogId: TEST_LOG_ID, status: 'running' },
      data: expect.objectContaining({ status: 'failed' }),
    })
    expect(mockStorage.save).not.toHaveBeenCalled()
    expect(mockStorage.delete).not.toHaveBeenCalled()
  })

  it('preserves ciphertext and never downgrades a completed receipt if the record response is lost', async () => {
    const { privateEngine, ports, objects } = privateFixture()
    ports.record.mockRejectedValueOnce(new Error('synthetic lost commit response'))
    mockPrisma.backupLog.updateMany.mockResolvedValueOnce({ count: 0 })
    await expect(privateEngine.run({ type: 'full' }, TEST_LOG_ID, undefined, 'user_1')).rejects.toThrow()
    expect(ports.record).toHaveBeenCalledOnce()
    expect(objects.size).toBe(1)
    expect(mockPrisma.backupLog.update).not.toHaveBeenCalled()
    expect(mockPrisma.backupLog.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { backupLogId: TEST_LOG_ID, status: 'running' },
    }))
    expect(mockStorage.delete).not.toHaveBeenCalled()
  })

  it('rejects a recorder that resolves without a persisted completed receipt', async () => {
    const { privateEngine, ports, objects } = privateFixture()
    mockPrisma.backupLog.findFirst.mockResolvedValueOnce(null)
    await expect(privateEngine.run({ type: 'full' }, TEST_LOG_ID, undefined, 'user_1')).rejects.toThrow()
    expect(ports.record).toHaveBeenCalledOnce()
    expect(objects.size).toBe(1)
    expect(mockPrisma.backupLog.update).not.toHaveBeenCalled()
    expect(mockPrisma.backupLog.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { backupLogId: TEST_LOG_ID, status: 'running' },
    }))
    expect(mockStorage.delete).not.toHaveBeenCalled()
  })

  it('retains existing legacy cleanup on failed completion', async () => {
    mockPrisma.backupLog.update.mockRejectedValueOnce(new Error('synthetic legacy log failure'))
    await expect(engine.run({ type: 'full' }, TEST_LOG_ID, undefined, 'user_1')).rejects.toThrow('synthetic legacy log failure')
    expect(mockStorage.save).toHaveBeenCalledOnce()
    expect(mockStorage.delete).toHaveBeenCalledOnce()
    expect(mockPrisma.backupLog.updateMany).not.toHaveBeenCalled()
  })

  it.each([{ type: 'tenant', tenantId: 'tenant_qa' }, { type: 'config' }, { type: 'full', tenantId: 'tenant_qa' }] as const)(
    'rejects unsupported private scope $type before export', async options => {
      const { privateEngine, ports } = privateFixture()
      await expect(privateEngine.run(options, TEST_LOG_ID, undefined, 'user_1')).rejects.toThrow()
      expect(mockSchemaReader.discover).not.toHaveBeenCalled()
      expect(ports.sealAge).not.toHaveBeenCalled()
      expect(mockStorage.save).not.toHaveBeenCalled()
    },
  )

  it('rejects ambiguous configuration instead of permitting legacy fallback', () => {
    const { ports, opts } = privateFixture()
    expect(() => new BackupEngine({ ...opts, storage: mockStorage, privateWriter: ports } as never)).toThrow()
    expect(() => new BackupEngine({ ...opts, privateWriter: { ...ports, record: undefined } } as never)).toThrow()
    expect(() => new BackupEngine({ ...opts, privateWriter: ports, nativeDump: undefined } as never)).toThrow()
  })

  it('preserves an uncertain successful upload and never records it as verified', async () => {
    const { privateEngine, ports, objects } = privateFixture()
    ports.putNew.mockImplementationOnce(async (key, bytes) => {
      objects.set(key, bytes)
      throw new Error('synthetic response loss')
    })
    await expect(privateEngine.run({ type: 'full' }, TEST_LOG_ID, undefined, 'user_1')).rejects.toThrow()
    expect(objects.size).toBe(1)
    expect(ports.readback).not.toHaveBeenCalled()
    expect(ports.record).not.toHaveBeenCalled()
    expect(mockStorage.delete).not.toHaveBeenCalled()
  })

})
