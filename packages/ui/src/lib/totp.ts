import { runtimeFetch } from './runtime-fetch';

const TOTP_ENDPOINT = '/api/auth/totp';

export type TotpStatus = {
  available: boolean;
  enabled: boolean;
  enabledAt: string | null;
  recoveryCodesRemaining: number;
};

export type TotpSetup = {
  setupId: string;
  secret: string;
  otpauthUrl: string;
};

export const defaultTotpStatus: TotpStatus = {
  available: false,
  enabled: false,
  enabledAt: null,
  recoveryCodesRemaining: 0,
};

/** Thrown when the server refuses the password or code, so the caller can show its own wording. */
export class TotpCredentialsError extends Error {}

const request = async <T>(path: string, body?: Record<string, string>): Promise<T> => {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (body) headers['Content-Type'] = 'application/json';
  const response = await runtimeFetch(path, {
    method: body ? 'POST' : 'GET',
    credentials: 'include',
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  // SAFETY: these routes answer with T on success and `{ error }` otherwise; `error` is type-checked before use.
  const payload = await response.json().catch(() => null) as (T & { error?: unknown }) | null;
  if (response.status === 401) {
    throw new TotpCredentialsError(typeof payload?.error === 'string' ? payload.error : 'Invalid credentials');
  }
  if (!response.ok || !payload) {
    throw new Error(typeof payload?.error === 'string' ? payload.error : `Request failed (${response.status})`);
  }
  return payload;
};

export const fetchTotpStatus = async (): Promise<TotpStatus> => {
  try {
    return { ...defaultTotpStatus, ...await request<TotpStatus>(TOTP_ENDPOINT) };
  } catch {
    return defaultTotpStatus;
  }
};

export const beginTotpSetup = (password: string) => request<TotpSetup>(`${TOTP_ENDPOINT}/setup`, { password });

export const confirmTotpSetup = async (setupId: string, code: string): Promise<string[]> => {
  const payload = await request<{ recoveryCodes: string[] }>(`${TOTP_ENDPOINT}/enable`, { setupId, code });
  return payload.recoveryCodes;
};

export const disableTotp = async (password: string, code: string): Promise<void> => {
  await request(`${TOTP_ENDPOINT}/disable`, { password, code });
};

export const regenerateTotpRecoveryCodes = async (password: string, code: string): Promise<string[]> => {
  const payload = await request<{ recoveryCodes: string[] }>(`${TOTP_ENDPOINT}/recovery-codes`, { password, code });
  return payload.recoveryCodes;
};
