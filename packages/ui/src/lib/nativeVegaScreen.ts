/**
 * The native Vega call of the iOS app (packages/mobile/ios/App/App/VegaNativePlugin.swift): a full-screen
 * SwiftUI view that speaks the same `/api/vega/ws` protocol itself, so the conversation keeps going in the
 * background and on the lock screen, where WebKit cuts the page's microphone. The page hands over the
 * endpoint it resolved; in relay mode only the page can open the sealed tunnel, so it carries the frames.
 */

import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { z } from 'zod';

import { currentRuntimeTransport } from '@/lib/hosts/runtime/runtime-transport';
import { getClientPlatform } from '@/lib/platform';
import { openRuntimeWebSocket } from '@/lib/relay/runtime-socket';
import type { RelayTunnelWebSocket } from '@/lib/relay/tunnel-client';
import { getRuntimeBearerTokenSync, getRuntimeExtraHeadersSync, getRuntimeUrlAuthTokenSync, refreshRuntimeUrlAuthToken } from '@/lib/runtime-auth';
import { getRuntimeUrlResolver } from '@/lib/runtime-url';
import { readVegaClientId } from '@/lib/vega/vega-client';
import type { VegaPageTemplates } from '@/lib/vega/vega-page-templates';

const VEGA_WS_PATH = '/api/vega/ws';
const SOCKET_OPEN = 1;

type NativeEndpoint = { url: string; headers: Record<string, string> };

// The bridge does not check what the plugin emits, so every event is parsed before it is trusted.
const showSchema = z.object({ jobId: z.string(), sessionId: z.string(), hostId: z.string() });
const bridgeControlSchema = z.object({ action: z.enum(['start', 'stop']) });
const bridgeSendSchema = z.object({ text: z.string().optional(), audio: z.string().optional() });

type ShowRequest = z.infer<typeof showSchema>;
type BridgeFrame = z.infer<typeof bridgeSendSchema>;

interface VegaNativePlugin {
  open(options: NativeEndpoint & {
    transport: 'direct' | 'bridge';
    clientId: string;
    hostLabel: string;
    mediaBase: string;
    urlToken: string;
    pageTemplates: VegaPageTemplates;
  }): Promise<void>;
  close(): Promise<void>;
  setEndpoint(options: NativeEndpoint & { urlToken: string }): Promise<void>;
  deliver(options: { text?: string; audio?: string }): Promise<void>;
  bridgeStatus(options: { status: 'open' | 'closed' }): Promise<void>;
  addListener(event: 'closed' | 'needsEndpoint', listener: () => void): Promise<PluginListenerHandle>;
  addListener(event: 'show', listener: (data: Partial<ShowRequest>) => void): Promise<PluginListenerHandle>;
  addListener(event: 'bridgeControl', listener: (data: { action?: string }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'bridgeSend', listener: (data: BridgeFrame) => void): Promise<PluginListenerHandle>;
}

const VegaNative = registerPlugin<VegaNativePlugin>('VegaNative');


/** Only the iOS app built with the plugin has the native screen; elsewhere the web call stays. */
export const hasNativeVegaScreen = (): boolean => getClientPlatform() === 'ios' && Capacitor.isPluginAvailable('VegaNative');

export const bytesToBase64 = (bytes: Uint8Array): string => {
  let binary = '';
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
};

export const base64ToBytes = (value: string): Uint8Array => Uint8Array.from(atob(value), (char) => char.charCodeAt(0));

/** The headers the runtime sends with every request, so the native socket authenticates the same way. */
export const nativeRequestHeaders = (extra: Record<string, string>, bearer: string): Record<string, string> => (
  bearer ? { ...extra, Authorization: `Bearer ${bearer}` } : { ...extra }
);

const resolveEndpoint = async (): Promise<NativeEndpoint> => {
  try {
    await refreshRuntimeUrlAuthToken();
  } catch {
    // No URL auth on this runtime: the upgrade goes without a token.
  }
  return {
    url: getRuntimeUrlResolver().websocket(VEGA_WS_PATH),
    headers: nativeRequestHeaders(getRuntimeExtraHeadersSync(), getRuntimeBearerTokenSync()),
  };
};

/** Relay mode: one tunnel socket per `start`, its frames passed through the plugin both ways. */
const createBridge = () => {
  let socket: RelayTunnelWebSocket | null = null;

  const stop = () => {
    const current = socket;
    socket = null;
    current?.close();
  };

  const start = () => {
    stop();
    let opened: RelayTunnelWebSocket;
    try {
      opened = openRuntimeWebSocket(getRuntimeUrlResolver().websocket(VEGA_WS_PATH));
    } catch {
      void VegaNative.bridgeStatus({ status: 'closed' });
      return;
    }
    opened.binaryType = 'arraybuffer';
    socket = opened;
    opened.onopen = () => {
      if (socket === opened) void VegaNative.bridgeStatus({ status: 'open' });
    };
    opened.onmessage = (event) => {
      if (socket !== opened) return;
      if (event.data instanceof ArrayBuffer) void VegaNative.deliver({ audio: bytesToBase64(new Uint8Array(event.data)) });
      else void VegaNative.deliver({ text: event.data });
    };
    opened.onclose = () => {
      if (socket !== opened) return;
      socket = null;
      void VegaNative.bridgeStatus({ status: 'closed' });
    };
  };

  const send = (frame: BridgeFrame) => {
    if (socket?.readyState !== SOCKET_OPEN) return;
    if (frame.text !== undefined) socket.send(frame.text);
    else if (frame.audio !== undefined) socket.send(base64ToBytes(frame.audio));
  };

  return { start, stop, send };
};

/**
 * Opens the native call over the page. `onClosed` runs once when the user ends it; `onShow` when Vega asks
 * to show a job's session (the page opens it behind the call).
 */
export const openNativeVegaScreen = async ({
  hostLabel,
  pageTemplates,
  onClosed,
  onShow,
}: {
  hostLabel: string;
  pageTemplates: VegaPageTemplates;
  onClosed: () => void;
  onShow: (request: ShowRequest) => void;
}): Promise<void> => {
  const relay = currentRuntimeTransport().relay.isActive();
  const bridge = relay ? createBridge() : null;
  const handles: PluginListenerHandle[] = [];
  const cleanup = () => {
    bridge?.stop();
    for (const handle of handles) void handle.remove();
  };

  handles.push(
    await VegaNative.addListener('closed', () => {
      cleanup();
      onClosed();
    }),
    await VegaNative.addListener('show', (data) => {
      const parsed = showSchema.safeParse(data);
      if (parsed.success) onShow(parsed.data);
    }),
    await VegaNative.addListener('needsEndpoint', () => {
      void resolveEndpoint().then((endpoint) => VegaNative.setEndpoint({ ...endpoint, urlToken: getRuntimeUrlAuthTokenSync() }));
    }),
  );
  if (bridge) {
    handles.push(
      await VegaNative.addListener('bridgeControl', (data) => {
        const parsed = bridgeControlSchema.safeParse(data);
        if (!parsed.success) return;
        if (parsed.data.action === 'start') bridge.start();
        else bridge.stop();
      }),
      await VegaNative.addListener('bridgeSend', (data) => {
        const parsed = bridgeSendSchema.safeParse(data);
        if (parsed.success) bridge.send(parsed.data);
      }),
    );
  }

  const endpoint = relay ? { url: '', headers: {} } : await resolveEndpoint();
  try {
    await VegaNative.open({
      ...endpoint,
      transport: relay ? 'bridge' : 'direct',
      clientId: readVegaClientId(),
      hostLabel,
      mediaBase: getRuntimeUrlResolver().api('/'),
      urlToken: getRuntimeUrlAuthTokenSync(),
      pageTemplates,
    });
  } catch (error) {
    cleanup();
    throw error;
  }
};
