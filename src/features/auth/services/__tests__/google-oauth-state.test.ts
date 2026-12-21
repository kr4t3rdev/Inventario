import { describe, expect, it } from 'vitest';
import { matchesGoogleOAuthState } from '../google-oauth-state';

describe('matchesGoogleOAuthState', () => {
  it('matches identical state values', () => {
    expect(matchesGoogleOAuthState('state-123', 'state-123')).toBe(true);
  });

  it('rejects missing state values', () => {
    expect(matchesGoogleOAuthState(undefined, 'state-123')).toBe(false);
    expect(matchesGoogleOAuthState('state-123', null)).toBe(false);
    expect(matchesGoogleOAuthState('', 'state-123')).toBe(false);
  });

  it('rejects mismatched state values including equal-length values', () => {
    expect(matchesGoogleOAuthState('state-123', 'state-456')).toBe(false);
    expect(matchesGoogleOAuthState('short', 'longer')).toBe(false);
  });
});
