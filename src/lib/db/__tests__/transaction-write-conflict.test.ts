import { describe, expect, it } from 'vitest';
import { isTransactionWriteConflict } from '../transaction-write-conflict';

describe('conflictos PostgreSQL envueltos por Prisma 7', () => {
  it.each(['40001', '40P01'])('reintenta P2010 solamente para SQLSTATE %s', code => {
    expect(isTransactionWriteConflict({ code: 'P2010', meta: { code } })).toBe(true);
  });
  it.each(['40001', '40P01'])('reconoce el adaptador anidado real de P2010 %s', originalCode => {
    const driverAdapterError = { name: 'DriverAdapterError', cause: { kind: 'TransactionWriteConflict', originalCode } };
    expect(isTransactionWriteConflict({ code: 'P2010', meta: { driverAdapterError } })).toBe(true);
  });
  it('no reintenta restricciones anidadas', () => {
    const driverAdapterError = { name: 'DriverAdapterError', cause: { kind: 'TransactionWriteConflict', originalCode: '23514' } };
    expect(isTransactionWriteConflict({ code: 'P2010', meta: { driverAdapterError } })).toBe(false);
  });
  it.each(['23514', '23505', '42P01'])('no reintenta restricción o error SQL %s', code => {
    expect(isTransactionWriteConflict({ code: 'P2010', meta: { code } })).toBe(false);
  });
});
