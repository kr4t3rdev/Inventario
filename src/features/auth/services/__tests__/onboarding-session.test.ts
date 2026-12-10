import { describe, expect, it } from 'vitest'
import { isOnboardingFlowOpen } from '../onboarding-session'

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
