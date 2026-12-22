import { z } from 'zod';
import { runtimeFetch } from '@/lib/runtime-fetch';

/**
 * Settings › Vega entries kept outside settings.json (`/api/vega/config`): the Gemini key and the remote hosts.
 * They stay on this machine's server; the UI only ever learns whether a secret is set and its last four characters.
 */
const secretStateSchema = z.object({ set: z.boolean(), last4: z.string().nullable() });

const vegaConfigSchema = z.object({
  geminiKey: secretStateSchema.extend({
    source: z.enum(['stored', 'env']).nullable(),
    envName: z.string().nullable(),
  }),
  hosts: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      url: z.string(),
      readRoots: z.array(z.string()),
      token: secretStateSchema,
    }),
  ),
  hostsError: z.string().nullable(),
});

export type VegaSecretState = z.infer<typeof secretStateSchema>;
export type VegaConfig = z.infer<typeof vegaConfigSchema>;

const testResultSchema = z.object({ ok: z.boolean(), error: z.string().optional() });
export type VegaTestResult = z.infer<typeof testResultSchema>;

/** One host as the form holds it. `token` is what was typed; empty keeps the stored one, `clearToken` removes it. */
export type VegaHostDraft = {
  id: string;
  label: string;
  url: string;
  readRoots: string;
  token: string;
  clearToken: boolean;
};

export type VegaHostPatch = {
  id: string;
  label?: string;
  url: string;
  token?: string;
  clearToken?: true;
  readRoots?: string[];
};

export const hostDraftFrom = (host: VegaConfig['hosts'][number]): VegaHostDraft => ({
  id: host.id,
  label: host.label === host.id ? '' : host.label,
  url: host.url,
  readRoots: host.readRoots.join('\n'),
  token: '',
  clearToken: false,
});

/** The patch for a draft: a blank token is left out so the server keeps the stored one. */
export const hostPatchFrom = (draft: VegaHostDraft): VegaHostPatch => {
  const readRoots = draft.readRoots.split('\n').map((root) => root.trim()).filter(Boolean);
  const token = draft.token.trim();
  return {
    id: draft.id.trim(),
    url: draft.url.trim(),
    ...(draft.label.trim() ? { label: draft.label.trim() } : {}),
    ...(token ? { token } : draft.clearToken ? { clearToken: true as const } : {}),
    ...(readRoots.length ? { readRoots } : {}),
  };
};

/** Google refused the Gemini key that was about to be saved; nothing was saved. */
export class VegaKeyRejectedError extends Error {}

const readJson = async <T>(response: Response, schema: z.ZodType<T>): Promise<T> => {
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const message = typeof body?.error === 'string' ? body.error : `HTTP ${response.status}`;
    throw body?.keyRejected === true ? new VegaKeyRejectedError(message) : new Error(message);
  }
  return schema.parse(await response.json());
};

const JSON_HEADERS = { 'Content-Type': 'application/json', Accept: 'application/json' };

export const fetchVegaConfig = async (): Promise<VegaConfig> =>
  readJson(await runtimeFetch('/api/vega/config', { headers: { Accept: 'application/json' } }), vegaConfigSchema);

/** `geminiKey` stores the key, `clear: ['geminiKey']` removes it. `hosts` replaces the whole list. */
export const updateVegaConfig = async (patch: { geminiKey?: string; clear?: ['geminiKey']; hosts?: VegaHostPatch[] }): Promise<VegaConfig> =>
  readJson(
    await runtimeFetch('/api/vega/config', { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(patch) }),
    vegaConfigSchema,
  );

/** A real short handshake with Gemini Live or the host, using what is saved. Errors arrive masked. */
export const testVegaConnection = async (target: { target: 'gemini' } | { target: 'host'; hostId: string }): Promise<VegaTestResult> =>
  readJson(
    await runtimeFetch('/api/vega/config/test', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(target) }),
    testResultSchema,
  );

/** Rebuilds Vega so saved hosts and the memory folder apply; an open call ends and reconnects. */
export const reconnectVega = async (): Promise<void> => {
  await readJson(await runtimeFetch('/api/vega/reconnect', { method: 'POST', headers: JSON_HEADERS }), z.object({ ok: z.literal(true) }));
};

/**
 * Saves the host list, then reconnects Vega so it applies. A failed reconnect does not undo the save,
 * so it comes back separately as `reconnectError`.
 */
export const saveVegaHosts = async (hosts: VegaHostPatch[]): Promise<{ config: VegaConfig; reconnectError: string | null }> => {
  const config = await updateVegaConfig({ hosts });
  try {
    await reconnectVega();
    return { config, reconnectError: null };
  } catch (error) {
    return { config, reconnectError: error instanceof Error ? error.message : String(error) };
  }
};

/** One short line spoken in `voice` by Gemini Live with the saved key, as a WAV blob. */
export const previewVegaVoice = async (voice: string): Promise<Blob> => {
  const response = await runtimeFetch('/api/vega/config/voice-preview', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ voice }) });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(typeof body?.error === 'string' ? body.error : `HTTP ${response.status}`);
  }
  return response.blob();
};
