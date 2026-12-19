import { describe, expect, it } from 'vitest';
import { resolvePrismaConnectionString } from '../prisma-client-config';

describe('resolvePrismaConnectionString', () => {
  it('prefiere la URL explícita del cliente', () => {
    expect(
      resolvePrismaConnectionString('postgresql://local/override', {
        DATABASE_URL: 'postgresql://local/default',
      }),
    ).toBe('postgresql://local/override');
  });

  it('usa DATABASE_URL cuando no se proporciona una URL explícita', () => {
    expect(
      resolvePrismaConnectionString(undefined, {
        DATABASE_URL: 'postgresql://local/default',
      }),
    ).toBe('postgresql://local/default');
  });

  it('falla si no existe ninguna URL de conexión', () => {
    expect(() => resolvePrismaConnectionString(undefined, {})).toThrow(
      'DATABASE_URL no está configurada para Prisma.',
    );
  });
});
