import React, { act } from 'react';
import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test';
import { Window } from 'happy-dom';

import type { VegaClientMessage, VegaServerMessage } from '@/lib/vega/vega-client';

type ClientOptions = { isConversationActive: () => boolean; onConnection: (connection: 'open' | 'connecting') => void; onMessage: (message: VegaServerMessage) => void };
let clientOptions: ClientOptions | null = null;
let sent: VegaClientMessage[] = [];
let micAllowed = false;
let audioSent = 0;
let onPcmSegment: (pcm: Int16Array) => void = () => undefined;
let recorderStopped: Promise<void> = Promise.resolve();

mock.module('@/lib/vega/vega-client', () => ({
  VegaClient: class {
    constructor(options: ClientOptions) {
      clientOptions = options;
    }
    start() {}
    stop() {}
    send(message: VegaClientMessage) {
      sent.push(message);
    }
    sendAudio() {
      audioSent += 1;
    }
  },
}));

mock.module('@/lib/dictation/use-dictation-audio-source', () => ({
  useDictationAudioSource: (options: { onPcmSegment: (pcm: Int16Array) => void }) => ({
    start: async () => {
      if (!micAllowed) throw new Error('denied');
    },
    stop: () => recorderStopped,
    subscribeLevel: () => {
      onPcmSegment = options.onPcmSegment;
      return () => undefined;
    },
  }),
}));

class SuspendedAudioContext {
  currentTime = 0;
  state = 'suspended';
  resume() {}
  close() {}
}

describe('useVegaSession microphone', () => {
  const dom = new Window({ url: 'http://localhost' });
  const originals = new Map<string, PropertyDescriptor | undefined>();
  beforeAll(() => {
    Object.assign(dom, { AudioContext: SuspendedAudioContext });
    for (const [name, value] of Object.entries({ window: dom, document: dom.document, navigator: dom.navigator, IS_REACT_ACT_ENVIRONMENT: true })) {
      originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
      Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    }
  });
  afterAll(async () => {
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
    await dom.happyDOM.close();
  });

  test('leaves the conversation inactive although the audio output was opened for it', async () => {
    const { useVegaSession } = await import('./useVegaSession');
    const { createRoot } = await import('react-dom/client');
    let session: ReturnType<typeof useVegaSession> | null = null;
    const Probe = () => {
      session = useVegaSession();
      return null;
    };
    const root = createRoot(document.createElement('div'));
    await act(async () => root.render(<Probe />));
    await act(async () => {
      await session!.startMic();
    });
    expect(session!.micStatus).toBe('denied');
    expect(clientOptions!.isConversationActive()).toBe(false);
    act(() => root.unmount());
  });

  test('mutes only the microphone, keeps the mute over a reconnect, and ends the call on its own command', async () => {
    micAllowed = true;
    const { useVegaSession } = await import('./useVegaSession');
    const { createRoot } = await import('react-dom/client');
    let session: ReturnType<typeof useVegaSession> | null = null;
    const Probe = () => {
      session = useVegaSession();
      return null;
    };
    const root = createRoot(document.createElement('div'));
    await act(async () => root.render(<Probe />));
    await act(async () => session!.pressMic());
    expect(session!.callActive).toBe(true);

    sent = [];
    await act(async () => session!.pressMic());
    expect(session!.micStatus).toBe('off');
    expect(session!.callActive).toBe(true);
    expect(clientOptions!.isConversationActive()).toBe(true);
    expect(sent).toEqual([{ type: 'mic', on: false }]);

    const reconnectAfter = async (state: 'listening' | 'asleep') => {
      await act(async () => clientOptions!.onMessage({ type: 'state', state, voiceAvailable: true }));
      sent = [];
      await act(async () => clientOptions!.onConnection('connecting'));
      await act(async () => clientOptions!.onConnection('open'));
      return sent;
    };
    expect(await reconnectAfter('listening')).toEqual([{ type: 'wake', rejoin: true }, { type: 'mic', on: false }]);
    expect(await reconnectAfter('asleep')).toEqual([]);

    sent = [];
    await act(async () => session!.pressMic());
    expect(session!.micStatus).toBe('on');
    expect(sent[0]).toEqual({ type: 'mic', on: true });

    sent = [];
    await act(async () => session!.endCall());
    expect(session!.callActive).toBe(false);
    expect(clientOptions!.isConversationActive()).toBe(false);
    expect(sent).toEqual([{ type: 'sleep' }]);
    act(() => root.unmount());
  });

  test('sends no sound during a nap, not even what was said before it is known after a reconnect', async () => {
    micAllowed = true;
    const { useVegaSession } = await import('./useVegaSession');
    const { createRoot } = await import('react-dom/client');
    let session: ReturnType<typeof useVegaSession> | null = null;
    const Probe = () => {
      session = useVegaSession();
      session.subscribeLevel(() => undefined);
      return null;
    };
    const setNap = (nap: { since: number } | null) => act(async () => clientOptions!.onMessage({ type: 'state', state: 'listening', voiceAvailable: true, nap }));
    const loud = new Int16Array(1600).fill(12000);
    const root = createRoot(document.createElement('div'));
    await act(async () => root.render(<Probe />));
    await act(async () => session!.pressMic());
    await setNap(null);
    audioSent = 0;
    onPcmSegment(loud);
    expect(audioSent).toBe(1);

    await setNap({ since: 1 });
    for (let i = 0; i < 5; i += 1) onPcmSegment(loud);
    await act(async () => clientOptions!.onConnection('connecting'));
    for (let i = 0; i < 5; i += 1) onPcmSegment(loud);
    await act(async () => clientOptions!.onConnection('open'));
    await setNap({ since: 1 });
    for (let i = 0; i < 5; i += 1) onPcmSegment(loud);
    expect(audioSent).toBe(1);

    await setNap(null);
    expect(audioSent).toBe(1);
    onPcmSegment(loud);
    expect(audioSent).toBe(2);

    // Another device begins the nap while this one is out of reach and somebody speaks.
    await act(async () => clientOptions!.onConnection('connecting'));
    for (let i = 0; i < 5; i += 1) onPcmSegment(loud);
    await act(async () => clientOptions!.onConnection('open'));
    await setNap({ since: 2 });
    await setNap(null);
    expect(audioSent).toBe(2);
    act(() => root.unmount());
  });

  test('sends no audio and no wake once muted, not even while the recorder is still stopping', async () => {
    micAllowed = true;
    const { useVegaSession } = await import('./useVegaSession');
    const { createRoot } = await import('react-dom/client');
    let session: ReturnType<typeof useVegaSession> | null = null;
    const Probe = () => {
      session = useVegaSession();
      session.subscribeLevel(() => undefined);
      return null;
    };
    const setVoiceState = (state: 'listening' | 'asleep' | 'connecting') => act(async () => clientOptions!.onMessage({ type: 'state', state, voiceAvailable: true }));
    const loud = new Int16Array(1600).fill(12000);
    const root = createRoot(document.createElement('div'));
    await act(async () => root.render(<Probe />));
    await act(async () => session!.pressMic());
    await setVoiceState('listening');
    audioSent = 0;
    onPcmSegment(loud);
    expect(audioSent).toBe(1);

    await setVoiceState('connecting');
    onPcmSegment(loud);
    let finishStop = () => {};
    recorderStopped = new Promise((resolve) => (finishStop = resolve));
    audioSent = 0;
    sent = [];
    let muting: Promise<void> = Promise.resolve();
    await act(async () => {
      muting = session!.pressMic();
    });
    expect(sent).toEqual([{ type: 'mic', on: false }]);
    await setVoiceState('listening');
    for (let i = 0; i < 5; i += 1) onPcmSegment(loud);
    await setVoiceState('asleep');
    for (let i = 0; i < 5; i += 1) onPcmSegment(loud);
    await act(async () => {
      finishStop();
      await muting;
    });
    await setVoiceState('listening');
    expect(audioSent).toBe(0);
    expect(sent).toEqual([{ type: 'mic', on: false }]);
    act(() => root.unmount());
  });
});
