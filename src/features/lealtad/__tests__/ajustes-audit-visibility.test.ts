import { describe, expect, it, vi } from 'vitest';

const { auditLog } = vi.hoisted(() => ({
  auditLog: { findMany: vi.fn().mockResolvedValue([]), count: vi.fn().mockResolvedValue(0) },
}));
vi.mock('@/lib/prisma', () => ({ default: { auditLog } }));

import { AuditLogService } from '@/lib/services/audit-log-service';

describe('las operaciones CRM no se publican en la consulta de auditoría contable', () => {
  it.each([undefined, 'LEALTAD_AJUSTE', 'CRM_ANALYTICS_MANUAL'])('excluye el motivo y el actor incluso con filtro explícito (%s)', async entidad => {
    await AuditLogService.getLogs({ entidad });
    const where = {
      entidad: { notIn: ['LEALTAD_AJUSTE', 'CRM_ANALYTICS_MANUAL'] },
      ...(entidad ? { AND: { entidad } } : {}),
    };
    expect(auditLog.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ where }));
    expect(auditLog.count).toHaveBeenLastCalledWith({ where });
  });
});
