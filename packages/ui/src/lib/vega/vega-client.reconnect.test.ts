import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';

class FakeSocket {
  readyState = 0;
  binaryType = '';
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  send(): void {}
  close(): void {
    this.readyState = 3;
  }
  drop(): void {
    this.readyState = 3;
    this.onclose?.();
  }
}

const sockets: FakeSocket[] = [];

mock.module('@/lib/relay/runtime-socket', () => ({
  openRuntimeWebSocket: () => {
    const socket = new FakeSocket();
    sockets.push(socket);
    return socket;
  },
}));
mock.module('@/lib/runtime-auth', () => ({ refreshRuntimeUrlAuthToken: async () => undefined }));
mock.module('@/lib/runtime-url', () => ({ getRuntimeUrlResolver: () => ({ websocket: (path: string) => `ws://test${path}` }) }));
mock.module('@/lib/platform', () => ({ getClientPlatform: () => 'desktop' }));

const page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
const timers: Array<{ delay: number; run: () => void }> = [];
const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;

const { VegaClient } = await import('./vega-client');

const flush = () => new Promise((resolve) => realSetTimeout(resolve, 0));

const startDropped = async (isConversationActive: () => boolean) => {
  const client = new VegaClient({ onMessage: () => {}, onAudio: () => {}, onConnection: () => {}, isConversationActive });
  client.start();
  await flush();
  page.visibilityState = 'hidden';
  sockets.at(-1)!.drop();
  return client;
};

describe('VegaClient reconnect while the page is hidden', () => {
  beforeEach(() => {
    sockets.length = 0;
    timers.length = 0;
    page.visibilityState = 'visible';
    Object.assign(globalThis, {
      document: page,
      window: new EventTarget(),
      navigator: { onLine: true },
      setTimeout: (run: () => void, delay: number) => {
        timers.push({ delay, run });
        return timers.length;
      },
      clearTimeout: () => {},
    });
  });

  afterEach(() => {
    Object.assign(globalThis, { setTimeout: realSetTimeout, clearTimeout: realClearTimeout });
  });

  test('reconnects at full speed during a conversation', async () => {
    const client = await startDropped(() => true);
    expect(timers.at(-1)!.delay).toBe(500);
    timers.at(-1)!.run();
    await flush();
    expect(sockets).toHaveLength(2);
    client.stop();
  });

  test('stays slow when idle, and the slow timer still reconnects', async () => {
    const client = await startDropped(() => false);
    expect(timers.at(-1)!.delay).toBe(60_000);
    timers.at(-1)!.run();
    await flush();
    expect(sockets).toHaveLength(2);
    client.stop();
  });

  test('coming back to the page reconnects at once', async () => {
    const client = await startDropped(() => false);
    page.visibilityState = 'visible';
    page.dispatchEvent(new Event('visibilitychange'));
    await flush();
    expect(sockets).toHaveLength(2);
    client.stop();
  });
});
