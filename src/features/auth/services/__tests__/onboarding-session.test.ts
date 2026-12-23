import { describe, expect, it } from 'vitest'
import { NextRequest } from 'next/server'
import { getOnboardingToken, isOnboardingFlowOpen } from '../onboarding-session'

describe('isOnboardingFlowOpen', () => {
  it.each([
    'pending_email_verification',
    'selecting_user_type',
    'selecting_tenant',
    'awaiting_manager_approval',
    'awaiting_global_approval',
    'awaiting_sales_agent_approval',
  ])('accepts the active onboarding status %s', (status) => {
    expect(isOnboardingFlowOpen(status)).toBe(true)
  })

  it.each([null, 'completed', 'active', 'rejected', 'unknown'])
    ('rejects a closed or unknown onboarding status %s', (status) => {
      expect(isOnboardingFlowOpen(status)).toBe(false)
    })
})


describe('getOnboardingToken', () => {
  it('prefers the newly issued HttpOnly cookie over a stale browser Bearer token', () => {
    const request = new NextRequest('https://app.example.com/api/auth/onboarding/me', {
      headers: { cookie: 'onboarding_token=current', authorization: 'Bearer stale' },
    })
    expect(getOnboardingToken(request)).toBe('current')
  })

  it('keeps legacy Bearer-only onboarding working', () => {
    const request = new NextRequest('https://app.example.com/api/auth/onboarding/me', {
      headers: { authorization: 'Bearer legacy' },
    })
    expect(getOnboardingToken(request)).toBe('legacy')
  })
})
