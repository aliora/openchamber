import { z } from 'zod';
import { runtimeFetch } from '@/lib/runtime-fetch';

export const REMOTE_CONTROL_REASONS = ['cli-missing', 'cli-too-old', 'signed-out', 'org-policy', 'untrusted-folder', 'no-consent', 'home-folder', 'folder-missing', 'account-invalid'] as const;
export type RemoteControlReason = typeof REMOTE_CONTROL_REASONS[number];

const remoteControlSchema = z.object({
  enabled: z.boolean(),
  accountId: z.string().min(1),
  directory: z.string().nullable(),
  effectiveDirectory: z.string().nullable(),
  state: z.enum(['stopped', 'starting', 'running', 'restarting', 'blocked']),
  reason: z.enum(REMOTE_CONTROL_REASONS).nullable().catch(null),
  pid: z.number().nullable(),
  startedAt: z.number().nullable(),
  restarts: z.number(),
  nextRestartAt: z.number().nullable(),
  account: z.object({ id: z.string(), label: z.string(), email: z.string().nullish() }).nullable(),
  environmentUrl: z.string().nullable(),
  log: z.array(z.string()),
});
export type RemoteControlStatus = z.infer<typeof remoteControlSchema>;
export type RemoteControlChange = Partial<Pick<RemoteControlStatus, 'enabled' | 'accountId' | 'directory'>>;

const PATH = '/api/engines/claude/remote-control';

const request = async (suffix: string, init?: RequestInit): Promise<RemoteControlStatus> => {
  const response = await runtimeFetch(`${PATH}${suffix}`, init);
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = z.object({ error: z.string() }).safeParse(body);
    throw new Error(error.success ? error.data.error : `Request failed (${response.status})`);
  }
  return remoteControlSchema.parse(body);
};

export const fetchRemoteControl = (): Promise<RemoteControlStatus> => request('');

export const changeRemoteControl = (change: RemoteControlChange): Promise<RemoteControlStatus> => request('', {
  method: 'PUT',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(change),
});

export const restartRemoteControl = (): Promise<RemoteControlStatus> => request('/restart', { method: 'POST' });

export const trustRemoteControlFolder = (): Promise<RemoteControlStatus> => request('/trust-folder', { method: 'POST' });
