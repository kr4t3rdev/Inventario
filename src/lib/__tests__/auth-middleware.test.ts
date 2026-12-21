import { describe, it, expect, beforeEach, vi } from 'vitest'

const fixtureAccess = 'synthetic-access';
import { NextRequest } from 'next/server'
import { authenticateUser, resolveTenantContext } from '../auth-middleware'
import { prisma } from '../prisma'
import { auth } from '@/lib/better-auth'

vi.mock('../prisma', () => ({
  prisma: {
    session: {
      findUnique: vi.fn(),
    },
    user: {
      findUnique: vi.fn(),
    },
    tenantMembership: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
    },
    tenantLicense: {
      findFirst: vi.fn(),
    },
  },
}))

vi.mock('@/lib/db/platform-prisma', async () => {
  const { prisma } = await import('../prisma')
  return { prismaPlatform: prisma, default: prisma }
})

vi.mock('@/lib/better-auth', () => ({
  auth: { api: { getSession: vi.fn() } },
}))

describe('authenticateUser', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(auth.api.getSession).mockResolvedValue({ user: { id: 'user-1' } } as never)
  })

  it('should return error if no authorization header', async () => {
    const mockRequest = new NextRequest(
      new Request('http://localhost/api/test')
    )

    const result = await authenticateUser(mockRequest)

    if ('status' in result) {
      expect(result.status).toBe(401)
    } else {
      throw new Error('Expected error response')
    }
  })

  it('should return error if Bearer token missing', async () => {
    const mockRequest = new NextRequest(
      new Request('http://localhost/api/test', {
        headers: { authorization: 'Invalid token' },
      })
    )

    const result = await authenticateUser(mockRequest)

    if ('status' in result) {
      expect(result.status).toBe(401)
    } else {
      throw new Error('Expected error response')
    }
  })

  it('should return error if session token is invalid', async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue(null as never)
    const mockRequest = new NextRequest(
      new Request('http://localhost/api/test', {
        headers: { authorization: 'Bearer invalid.token' },
      })
    )

    const result = await authenticateUser(mockRequest)

    if ('status' in result) {
      expect(result.status).toBe(401)
    } else {
      throw new Error('Expected error response')
    }
  })

  it('keeps the context closed for a company with licensing history but no current license', async () => {
    vi.mocked(prisma.tenantMembership.findUnique).mockResolvedValue({
      tenantId: 'company-a', tenantRole: 'manager', isActive: true,
    } as never);
    vi.mocked(prisma.tenantLicense.findFirst).mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ tenantLicenseId: 'expired-license' } as never);

    await expect(resolveTenantContext('user-1', 'company-a')).resolves.toBeNull();
  });

  it('checks the app deadlines even when the provider session is live', async () => {
    const request = new NextRequest('http://localhost/api/test', {
      headers: { authorization: 'Bearer synthetic-access' },
    });
    vi.mocked(prisma.session.findUnique).mockResolvedValue(null);
    const result = await authenticateUser(request);
    expect(result).toMatchObject({ status: 401 });
    expect(prisma.session.findUnique).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        token: fixtureAccess,
        accessExpiresAt: { gt: expect.any(Date) },
        refreshExpiresAt: { gt: expect.any(Date) },
        expiresAt: { gt: expect.any(Date) },
      }),
    }));
  });

  it('aplica la vigencia de la cuenta a una sesión de API válida', async () => {
    vi.mocked(prisma.session.findUnique).mockResolvedValue({
      activeTenantId: null, expiresAt: new Date(Date.now() + 60_000), userId: 'user-1',
    } as never);
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      userId: 'user-1', name: 'Test User', email: 'test@example.com', role: 'user',
      isActive: true, expiresAt: new Date(Date.now() - 1),
    } as never);

    const request = new NextRequest('http://localhost/api/test', {
      headers: { authorization: 'Bearer synthetic-access' },
    });
    await expect(authenticateUser(request)).resolves.toMatchObject({ status: 403 });
  });

  it('should return user if authentication successful', async () => {
    const mockUser = {
      userId: 'user-1',
      name: 'Test User',
      email: 'test@example.com',
      role: 'user' as const,
      isActive: true,
    }

    const mockToken = 'valid.jwt.token'

    const mockRequest = new NextRequest(
      new Request('http://localhost/api/test', {
        headers: { authorization: `Bearer ${mockToken}` },
      })
    )

    vi.mocked(prisma.session.findUnique).mockResolvedValue({
      activeTenantId: null,
      expiresAt: new Date(Date.now() + 1000000),
      userId: 'user-1',
    } as any)

    vi.mocked(prisma.user.findUnique).mockResolvedValue(mockUser as any)

    const result = await authenticateUser(mockRequest)

    if ('status' in result) {
      throw new Error('Expected user object, got error response')
    }

    expect(result.user).toEqual(mockUser)
  })

  it('preserves planName and planFeatures from the resolved tenant context', async () => {
    const mockToken = 'valid.jwt.token'

    const mockRequest = new NextRequest(
      new Request('http://localhost/api/test', {
        headers: { authorization: `Bearer ${mockToken}` },
      })
    )

    vi.mocked(prisma.session.findUnique).mockResolvedValue({
      activeTenantId: 'tenant-basic',
      expiresAt: new Date(Date.now() + 1000000),
      userId: 'user-1',
    } as any)

    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      userId: 'user-1',
      name: 'Test User',
      email: 'test@example.com',
      role: 'manager',
      isActive: true,
    } as any)

    vi.mocked(prisma.tenantMembership.findUnique).mockResolvedValue({
      tenantId: 'tenant-basic',
      userId: 'user-1',
      tenantRole: 'manager',
      isActive: true,
    } as any)

    vi.mocked(prisma.tenantLicense.findFirst).mockResolvedValue({
      maxUsuarios: 3,
      maxAlmacenes: 2,
      maxProductos: 500,
      expiracion: new Date(Date.now() + 1000000),
      features: {
        empleados: true,
        nomina: true,
        asistencia: true,
        vacaciones: true,
      },
      plan: {
        nombre: 'Básico',
      },
    } as any)

    const result = await authenticateUser(mockRequest)

    if ('status' in result) {
      throw new Error('Expected user object, got error response')
    }

    expect(result.user).toEqual(
      expect.objectContaining({
        tenantId: 'tenant-basic',
        tenantRole: 'manager',
        planName: 'Básico',
        planFeatures: {
          empleados: true,
          nomina: true,
          asistencia: true,
          vacaciones: true,
        },
      }),
    )
  })

  it('merges plan features with explicit license overrides', async () => {
    const mockToken = 'valid.jwt.token'

    const mockRequest = new NextRequest(
      new Request('http://localhost/api/test', {
        headers: { authorization: `Bearer ${mockToken}` },
      })
    )

    vi.mocked(prisma.session.findUnique).mockResolvedValue({
      activeTenantId: 'tenant-basic',
      expiresAt: new Date(Date.now() + 1000000),
      userId: 'user-1',
    } as any)

    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      userId: 'user-1',
      name: 'Test User',
      email: 'test@example.com',
      role: 'manager',
      isActive: true,
    } as any)

    vi.mocked(prisma.tenantMembership.findUnique).mockResolvedValue({
      tenantId: 'tenant-basic',
      userId: 'user-1',
      tenantRole: 'manager',
      isActive: true,
    } as any)

    vi.mocked(prisma.tenantLicense.findFirst).mockResolvedValue({
      maxUsuarios: 3,
      maxAlmacenes: 2,
      maxProductos: 500,
      maxClientes: 50,
      expiracion: new Date(Date.now() + 1000000),
      features: {
        contabilidad: false,
      },
      featureOverrides: {
        'reportes-financieros': false,
      },
      plan: {
        nombre: 'Básico',
        features: {
          contabilidad: true,
          'reportes-financieros': true,
        },
      },
    } as any)

    const result = await authenticateUser(mockRequest)

    if ('status' in result) {
      throw new Error('Expected user object, got error response')
    }

    expect(result.user).toEqual(
      expect.objectContaining({
        planName: 'Básico',
        planFeatures: {
          contabilidad: true,
          'reportes-financieros': false,
        },
      }),
    )
  })

  it('should return error if session is revoked', async () => {
    const mockToken = 'valid.jwt.token'

    const mockRequest = new NextRequest(
      new Request('http://localhost/api/test', {
        headers: { authorization: `Bearer ${mockToken}` },
      })
    )

    vi.mocked(prisma.session.findUnique).mockResolvedValue(null)

    const result = await authenticateUser(mockRequest)

    if ('status' in result) {
      expect(result.status).toBe(401)
    } else {
      throw new Error('Expected error response')
    }
  })

  it('should return error if session expired', async () => {
    const mockToken = 'valid.jwt.token'

    const mockRequest = new NextRequest(
      new Request('http://localhost/api/test', {
        headers: { authorization: `Bearer ${mockToken}` },
      })
    )

    vi.mocked(prisma.session.findUnique).mockResolvedValue({
      activeTenantId: null,
      expiresAt: new Date(Date.now() - 1000), // Expired
      userId: 'user-1',
    } as any)

    const result = await authenticateUser(mockRequest)

    if ('status' in result) {
      expect(result.status).toBe(401)
    } else {
      throw new Error('Expected error response')
    }
  })

  it('should return error if user not found', async () => {
    const mockToken = 'valid.jwt.token'

    const mockRequest = new NextRequest(
      new Request('http://localhost/api/test', {
        headers: { authorization: `Bearer ${mockToken}` },
      })
    )

    vi.mocked(prisma.session.findUnique).mockResolvedValue({
      activeTenantId: null,
      expiresAt: new Date(Date.now() + 1000000),
      userId: 'user-1',
    } as any)

    vi.mocked(prisma.user.findUnique).mockResolvedValue(null)

    const result = await authenticateUser(mockRequest)

    if ('status' in result) {
      expect(result.status).toBe(401)
    } else {
      throw new Error('Expected error response')
    }
  })

  it('should return error if user is inactive', async () => {
    const mockToken = 'valid.jwt.token'

    const mockRequest = new NextRequest(
      new Request('http://localhost/api/test', {
        headers: { authorization: `Bearer ${mockToken}` },
      })
    )

    vi.mocked(prisma.session.findUnique).mockResolvedValue({
      activeTenantId: null,
      expiresAt: new Date(Date.now() + 1000000),
      userId: 'user-1',
    } as any)

    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      userId: 'user-1',
      name: 'Test User',
      email: 'test@example.com',
      role: 'admin',
      isActive: false,
    } as any)

    const result = await authenticateUser(mockRequest)

    if ('status' in result) {
      expect(result.status).toBe(403)
    } else {
      throw new Error('Expected error response')
    }
  })

  it('returns a server error when session verification fails unexpectedly', async () => {
    const mockToken = 'invalid.jwt.token'

    const mockRequest = new NextRequest(
      new Request('http://localhost/api/test', {
        headers: { authorization: `Bearer ${mockToken}` },
      })
    )

    vi.mocked(auth.api.getSession).mockRejectedValue(new Error('Invalid token'))

    const result = await authenticateUser(mockRequest)

    if ('status' in result) {
      expect(result.status).toBe(500)
    } else {
      throw new Error('Expected error response')
    }
  })

  it('rejects onboarding-only sessions even with a tenant header', async () => {
    vi.mocked(prisma.session.findUnique).mockResolvedValue({
      userId: 'user-1',
      activeTenantId: '__tcp:onboarding-only__',
      expiresAt: new Date(Date.now() + 1000000),
    } as any)
    const request = new NextRequest(new Request('http://localhost/api/test', {
      headers: { authorization: 'Bearer onboarding-token', 'x-tenant-id': 'tenant-1' },
    }))

    const result = await authenticateUser(request)

    expect('status' in result ? result.status : null).toBe(401)
    expect(prisma.tenantMembership.findUnique).not.toHaveBeenCalled()
  })

  describe('tenant context resolution', () => {
    const mockToken = 'valid.tenant.jwt'
    const mockUser = {
      userId: 'user-1',
      name: 'Test User',
      email: 'test@example.com',
      role: 'user' as const,
      isActive: true,
    }
    const mockMembership = {
      membershipId: 'membership-1',
      tenantId: 'tenant-1',
      userId: 'user-1',
      tenantRole: 'admin',
      isActive: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    }

    beforeEach(() => {
      vi.mocked(prisma.session.findUnique).mockResolvedValue({
        activeTenantId: null,
        expiresAt: new Date(Date.now() + 1000000),
        userId: 'user-1',
      } as any)
      vi.mocked(prisma.user.findUnique).mockResolvedValue(mockUser as any)
    })

    it('attaches tenantId and tenantRole when membership exists', async () => {
      vi.mocked(prisma.tenantMembership.findFirst).mockResolvedValue(mockMembership as any)
      vi.mocked(prisma.tenantLicense.findFirst).mockResolvedValue(null)

      const request = new NextRequest(
        new Request('http://localhost/api/test', {
          headers: { authorization: `Bearer ${mockToken}` },
        })
      )

      const result = await authenticateUser(request)

      if ('status' in result) {
        throw new Error('Expected user, got error')
      }

      expect(result.user.tenantId).toBe('tenant-1')
      expect(result.user.tenantRole).toBe('manager')
    })

    it('enforces a mapped mobile GET permission and rejects mutations on GET-only routes', async () => {
      vi.mocked(prisma.tenantMembership.findFirst).mockResolvedValue({
        ...mockMembership,
        tenantRole: 'manager',
      } as any)
      vi.mocked(prisma.tenantLicense.findFirst).mockResolvedValue(null)

      const readRequest = new NextRequest(
        new Request('http://localhost/api/mobile/v1/facturas', {
          headers: { authorization: `Bearer ${mockToken}` },
        }),
      )
      const readResult = await authenticateUser(readRequest)
      expect('status' in readResult ? readResult.status : readResult.user.tenantId).toBe('tenant-1')

      const writeRequest = new NextRequest(
        new Request('http://localhost/api/mobile/v1/facturas', {
          method: 'POST',
          headers: { authorization: `Bearer ${mockToken}` },
        }),
      )
      const writeResult = await authenticateUser(writeRequest)
      expect('status' in writeResult ? writeResult.status : null).toBe(405)
    })

    it('permite al rol económico consultar contabilidad pero deniega crear un préstamo', async () => {
      vi.mocked(prisma.tenantMembership.findFirst).mockResolvedValue({
        ...mockMembership,
        tenantRole: 'economico',
      } as any)
      vi.mocked(prisma.tenantLicense.findFirst).mockResolvedValue(null)

      const readRequest = new NextRequest(
        new Request('http://localhost/api/mobile/v1/accounting/cash-loans', {
          headers: { authorization: `Bearer ${mockToken}` },
        }),
      )
      const readResult = await authenticateUser(readRequest)
      expect('status' in readResult ? readResult.status : readResult.user.tenantRole).toBe(
        'economico',
      )

      const writeRequest = new NextRequest(
        new Request('http://localhost/api/mobile/v1/accounting/cash-loans', {
          method: 'POST',
          headers: { authorization: `Bearer ${mockToken}` },
        }),
      )
      const writeResult = await authenticateUser(writeRequest)
      expect('status' in writeResult ? writeResult.status : null).toBe(403)
    })

    it('resolves tenant from x-tenant-id header when provided', async () => {
      vi.mocked(prisma.tenantMembership.findUnique).mockResolvedValue(mockMembership as any)
      vi.mocked(prisma.tenantLicense.findFirst).mockResolvedValue(null)

      const request = new NextRequest(
        new Request('http://localhost/api/test', {
          headers: {
            authorization: `Bearer ${mockToken}`,
            'x-tenant-id': 'tenant-1',
          },
        })
      )

      const result = await authenticateUser(request)

      if ('status' in result) {
        throw new Error('Expected user, got error')
      }

      // Should use findUnique (exact match) instead of findFirst
      expect(prisma.tenantMembership.findUnique).toHaveBeenCalledWith({
        where: { tenantId_userId: { tenantId: 'tenant-1', userId: 'user-1' } },
      })
      expect(result.user.tenantId).toBe('tenant-1')
    })

    it('does not attach tenant context when no membership exists', async () => {
      vi.mocked(prisma.tenantMembership.findFirst).mockResolvedValue(null)

      const request = new NextRequest(
        new Request('http://localhost/api/test', {
          headers: { authorization: `Bearer ${mockToken}` },
        })
      )

      const result = await authenticateUser(request)

      if ('status' in result) {
        throw new Error('Expected user, got error')
      }

      expect(result.user.tenantId).toBeUndefined()
      expect(result.user.tenantRole).toBeUndefined()
    })

    it('attaches planLimits when tenant has active license', async () => {
      vi.mocked(prisma.tenantMembership.findFirst).mockResolvedValue(mockMembership as any)
      vi.mocked(prisma.tenantLicense.findFirst).mockResolvedValue({
        maxUsuarios: 10,
        maxAlmacenes: 5,
        maxProductos: 500,
        maxClientes: 250,
      } as any)

      const request = new NextRequest(
        new Request('http://localhost/api/test', {
          headers: { authorization: `Bearer ${mockToken}` },
        })
      )

      const result = await authenticateUser(request)

      if ('status' in result) {
        throw new Error('Expected user, got error')
      }

      expect(result.user.planLimits).toEqual({
        maxUsuarios: 10,
        maxAlmacenes: 5,
        maxProductos: 500,
        maxClientes: 250,
      })
    })
  })
})
