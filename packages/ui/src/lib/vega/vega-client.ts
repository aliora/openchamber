/**
 * WebSocket client for the Vega broker (`/api/vega/ws`).
 *
 * Text frames carry the JSON control protocol, binary frames carry audio:
 * PCM16 LE 16 kHz mono from the microphone, PCM16 LE 24 kHz from Vega.
 * Server messages are parsed here once; consumers only see the typed shapes.
 */
import { z } from 'zod';

import { readClientDevice, type ClientDevice } from '@/lib/clientDevice';
import { getClientPlatform } from '@/lib/platform';
import { openRuntimeWebSocket } from '@/lib/relay/runtime-socket';
import type { RelayTunnelWebSocket } from '@/lib/relay/tunnel-client';
import { refreshRuntimeUrlAuthToken } from '@/lib/runtime-auth';
import { getRuntimeUrlResolver } from '@/lib/runtime-url';

/** What Always approve would cover, named by the server: an own action or a job's tool. */
export const approvalTypeSchema = z.object({
  kind: z.string(),
  tool: z.string().optional(),
  rule: z.string().optional(),
  irreversible: z.boolean(),
});

const pendingItemSchema = z.object({
  id: z.string(),
  jobId: z.string(),
  kind: z.enum(['form', 'permission']),
  title: z.string(),
  detail: z.string(),
  critical: z.boolean(),
  irreversible: z.boolean().default(false),
  approvalType: approvalTypeSchema.optional(),
});

/** What a job is doing now, worded by the client; a kind a newer server adds reads as no step. */
const jobStepSchema = z.object({
  kind: z.enum(['read', 'write', 'command', 'test', 'search', 'web', 'agent', 'other']),
  detail: z.string(),
});

const jobSchema = z.object({
  id: z.string(),
  hostId: z.string(),
  hostLabel: z.string(),
  sessionId: z.string(),
  title: z.string(),
  status: z.enum(['running', 'waiting', 'done', 'error']),
  startedAt: z.number(),
  endedAt: z.number().optional(),
  pending: pendingItemSchema.optional(),
  step: jobStepSchema.optional().catch(undefined),
});

const transcriptSourceSchema = z.enum(['gemini', 'fallback', 'manager', 'narrator', 'system']);

/** A newer server may name a source or send a page this client does not know; the line itself still counts. */
const lineExtras = {
  source: transcriptSourceSchema.optional().catch(undefined),
  page: z.object({ html: z.string() }).optional().catch(undefined),
};

const activitySchema = z.object({
  type: z.literal('activity'),
  id: z.string(),
  jobId: z.string(),
  hostLabel: z.string(),
  kind: z.enum(['read', 'write', 'command', 'search', 'web', 'agent', 'other', 'approval']),
  label: z.string(),
  at: z.number(),
});

const mediaSchema = z.object({
  type: z.literal('media'),
  id: z.string(),
  jobId: z.string().nullable(),
  kind: z.enum(['image', 'video']),
  url: z.string(),
  caption: z.string(),
});

const voiceStateSchema = z.enum(['asleep', 'connecting', 'listening', 'thinking', 'speaking']);
const voiceEngineSchema = z.enum(['gemini', 'fallback']);
const voiceStageSchema = z.object({ stage: z.string(), note: z.string().nullable() });
// Which service hears and which one speaks now; hearing is null when it is set to stay on the host.
const voiceStagesSchema = z.object({ hearing: voiceStageSchema.nullable(), speech: voiceStageSchema });
const grantMethodSchema = z.enum(['faceid', 'button']);

const historyLineSchema = z.object({
  id: z.string(),
  role: z.enum(['user', 'vega', 'narrator']),
  text: z.string(),
  ...lineExtras,
  flags: z.array(z.string()).optional(),
  spoken: z.boolean().optional(),
  at: z.number().optional(),
});

const serverMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('state'),
    state: voiceStateSchema,
    voiceAvailable: z.boolean(),
    voiceEngine: voiceEngineSchema.optional(),
    voiceStages: voiceStagesSchema.optional().catch(undefined),
    nap: z.object({ since: z.number() }).nullish(),
    reason: z.string().optional(),
    grantAvailable: z.boolean().optional(),
    autoApprove: z.boolean().optional(),
    conversationId: z.string().optional(),
    autoApproveBy: z.object({ platform: z.string(), method: grantMethodSchema }).optional(),
    autoApproveExpiresInMs: z.number().optional(),
  }),
  z.object({
    type: z.literal('transcript'),
    role: z.enum(['user', 'vega', 'narrator']),
    text: z.string(),
    final: z.boolean(),
    id: z.string(),
    at: z.number().optional(),
    ...lineExtras,
    flags: z.array(z.string()).optional(),
  }),
  z.object({ type: z.literal('history'), lines: z.array(historyLineSchema) }),
  z.object({ type: z.literal('jobs'), jobs: z.array(jobSchema) }),
  z.object({ type: z.literal('job.step'), jobId: z.string(), step: jobStepSchema.nullable().catch(null) }),
  z.object({ type: z.literal('pending'), item: pendingItemSchema.nullable() }),
  z.object({ type: z.literal('show'), jobId: z.string(), sessionId: z.string(), hostId: z.string() }),
  z.object({ type: z.literal('error'), message: z.string(), itemId: z.string().optional() }),
  z.object({ type: z.literal('audio.flush') }),
  activitySchema,
  mediaSchema,
]);

export type VegaVoiceState = z.infer<typeof voiceStateSchema>;
export type VegaVoiceEngine = z.infer<typeof voiceEngineSchema>;
export type VegaVoiceStages = z.infer<typeof voiceStagesSchema>;
export type VegaTranscriptSource = z.infer<typeof transcriptSourceSchema>;
export type VegaPendingItem = z.infer<typeof pendingItemSchema>;
export type VegaJob = z.infer<typeof jobSchema>;
export type VegaJobStep = z.infer<typeof jobStepSchema>;
export type VegaServerMessage = z.infer<typeof serverMessageSchema>;
export type VegaActivity = z.infer<typeof activitySchema>;
export type VegaMedia = z.infer<typeof mediaSchema>;
export type VegaApprovalType = z.infer<typeof approvalTypeSchema>;
export type VegaGrantMethod = z.infer<typeof grantMethodSchema>;
type VegaPlatform = 'web' | 'desktop' | 'ios';

export type VegaClientMessage =
  | { type: 'hello'; clientId: string; platform: VegaPlatform; origin?: ClientDevice }
  /** `rejoin` marks a client coming back after a drop; it never takes the call from another device. */
  | { type: 'wake'; rejoin?: true }
  | { type: 'sleep' }
  /** Mutes or opens the microphone; the call goes on either way. */
  | { type: 'mic'; on: boolean }
  | { type: 'text'; text: string }
  | { type: 'interrupt' }
  | { type: 'approve'; jobId: string; itemId: string; decision: 'approve' | 'deny' }
  | { type: 'approve'; jobId: string; itemId: string; decision: 'approve'; scope: 'always'; method: VegaGrantMethod }
  | { type: 'revoke' }
  | { type: 'answer'; jobId: string; itemId: string; answer: string };

export type VegaConnection = 'connecting' | 'open' | 'closed';

/** A text frame as a server message; null for frames this client does not understand. */
export const parseVegaServerMessage = (raw: string): VegaServerMessage | null => {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = serverMessageSchema.safeParse(json);
  return parsed.success ? parsed.data : null;
};

const CLIENT_ID_STORAGE_KEY = 'openchamber.vega.clientId';
const SOCKET_OPEN = 1;
const SOCKET_CONNECTING = 0;
const RECONNECT_BASE_MS = 500;
const RECONNECT_MAX_MS = 8_000;
const RECONNECT_BACKGROUND_MS = 60_000;

/** This device's Vega client id; the native iOS call reuses it. */
export const readVegaClientId = (): string => {
  const stored = window.localStorage.getItem(CLIENT_ID_STORAGE_KEY);
  if (stored) return stored;
  const created = crypto.randomUUID();
  window.localStorage.setItem(CLIENT_ID_STORAGE_KEY, created);
  return created;
};

const resolvePlatform = (): VegaPlatform => {
  const platform = getClientPlatform();
  if (platform === 'ios') return 'ios';
  if (platform === 'desktop') return 'desktop';
  return 'web';
};

const isBackground = (): boolean => document.visibilityState === 'hidden' || navigator.onLine === false;

export type VegaClientHandlers = {
  onMessage: (message: VegaServerMessage) => void;
  onAudio: (pcm: ArrayBuffer) => void;
  onConnection: (connection: VegaConnection) => void;
  /** True while a conversation runs (a call, muted or not, or Vega audible); a hidden page then reconnects at full speed. */
  isConversationActive?: () => boolean;
};

/**
 * One connection to the broker for as long as `start` … `stop`. Drops are
 * retried with exponential backoff, slowed to a minute while the page is
 * offline or hidden with no conversation running, and woken early when it
 * comes back.
 */
export class VegaClient {
  private socket: RelayTunnelWebSocket | null = null;
  private running = false;
  private failures = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private wakeCleanup: (() => void) | null = null;

  constructor(private readonly handlers: VegaClientHandlers) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    void this.connect();
  }

  stop(): void {
    this.running = false;
    this.cancelReconnect();
    const socket = this.socket;
    this.socket = null;
    if (socket && (socket.readyState === SOCKET_OPEN || socket.readyState === SOCKET_CONNECTING)) socket.close();
    this.handlers.onConnection('closed');
  }

  send(message: VegaClientMessage): boolean {
    if (this.socket?.readyState !== SOCKET_OPEN) return false;
    this.socket.send(JSON.stringify(message));
    return true;
  }

  sendAudio(pcm: Int16Array): boolean {
    if (this.socket?.readyState !== SOCKET_OPEN) return false;
    this.socket.send(pcm);
    return true;
  }

  private async connect(): Promise<void> {
    this.handlers.onConnection('connecting');
    try {
      await refreshRuntimeUrlAuthToken();
    } catch {
      // No URL auth on this runtime: the upgrade goes without a token.
    }
    if (!this.running) return;

    let socket: RelayTunnelWebSocket;
    try {
      socket = openRuntimeWebSocket(getRuntimeUrlResolver().websocket('/api/vega/ws'));
    } catch {
      this.scheduleReconnect();
      return;
    }
    socket.binaryType = 'arraybuffer';
    this.socket = socket;

    socket.onopen = () => {
      if (this.socket !== socket) return;
      this.failures = 0;
      this.send({ type: 'hello', clientId: readVegaClientId(), platform: resolvePlatform(), origin: readClientDevice() });
      this.handlers.onConnection('open');
    };
    socket.onmessage = (event) => {
      if (this.socket !== socket) return;
      if (event.data instanceof ArrayBuffer) {
        this.handlers.onAudio(event.data);
        return;
      }
      const message = parseVegaServerMessage(event.data);
      if (message) this.handlers.onMessage(message);
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.handlers.onConnection('closed');
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect(): void {
    if (!this.running || this.reconnectTimer) return;
    this.failures += 1;
    const idleInBackground = navigator.onLine === false || (isBackground() && !this.handlers.isConversationActive?.());
    const delay = idleInBackground
      ? RECONNECT_BACKGROUND_MS
      : Math.min(RECONNECT_BASE_MS * 2 ** Math.min(this.failures - 1, 10), RECONNECT_MAX_MS);
    const reconnect = () => {
      this.cancelReconnect();
      if (this.running) void this.connect();
    };
    const wake = () => {
      if (!isBackground()) reconnect();
    };
    window.addEventListener('online', wake);
    document.addEventListener('visibilitychange', wake);
    this.wakeCleanup = () => {
      window.removeEventListener('online', wake);
      document.removeEventListener('visibilitychange', wake);
    };
    this.reconnectTimer = setTimeout(reconnect, delay);
  }

  private cancelReconnect(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.wakeCleanup?.();
    this.wakeCleanup = null;
  }
}
