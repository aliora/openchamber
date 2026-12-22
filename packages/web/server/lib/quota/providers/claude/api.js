const API_ORIGIN = 'https://api.anthropic.com';

// Without the query Anthropic answers `cedar_ember: null`, whatever the account holds.
export const USAGE_URL = `${API_ORIGIN}/api/oauth/usage?cedar_ember=1`;
export const PROFILE_URL = `${API_ORIGIN}/api/oauth/profile`;
export const limitResetUrl = (organizationId) =>
  `${API_ORIGIN}/api/organizations/${organizationId}/reset_rate_limits`;

export const authHeaders = (credential) => ({
  Authorization: `Bearer ${credential.accessToken}`,
  'anthropic-beta': 'oauth-2025-04-20'
});

export const isExpired = ({ expiresAt }) =>
  Number.isFinite(expiresAt) && expiresAt > 0 && expiresAt <= Date.now();
