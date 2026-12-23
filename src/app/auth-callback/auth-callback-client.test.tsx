import { render, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthCallbackClient } from './auth-callback-client'

const { replace, meAction } = vi.hoisted(() => ({ replace: vi.fn(), meAction: vi.fn() }))
const router = { replace }
const params = new URLSearchParams('isNewUser=true')
vi.mock('next/navigation', () => ({ useRouter: () => router, useSearchParams: () => params }))
vi.mock('@/features/auth/actions', () => ({ meAction }))

describe('OAuth callback routing', () => {
  beforeEach(() => vi.clearAllMocks())
  it.each([
    ['admin', '/admin'],
    ['salesAgent', '/sales-agent/referidos'],
    ['regularUser', '/busy/dashboard'],
  ])('routes authenticated %s by persisted role rather than URL flags', async (role, path) => {
    meAction.mockResolvedValue({ success: true, data: { user: { role } } })
    render(<AuthCallbackClient />)
    await waitFor(() => expect(replace).toHaveBeenCalledWith(path))
  })
})
