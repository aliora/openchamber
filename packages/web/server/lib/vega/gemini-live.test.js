import { afterEach, describe, expect, it } from 'vitest';

import { createGeminiLiveSession } from './gemini-live.js';
import { startFakeGeminiServer } from './fake-gemini-server.js';

const API_KEY = 'AIza-test-secret-key';

const nextEvent = (emitter, name) => new Promise((resolve) => emitter.once(name, resolve));

const waitFor = async (predicate, timeoutMs = 2000) => {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error('waitFor timed out');
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

const open = [];

const startPair = async (script = {}, sessionOptions = {}) => {
  const fake = await startFakeGeminiServer({ script });
  const session = createGeminiLiveSession({
    apiKey: API_KEY,
    model: 'gemini-4-live',
    voiceName: 'Aoede',
    systemInstruction: 'Sen Vega.',
    tools: [{ name: 'delegate', description: 'iş ver', behavior: 'NON_BLOCKING' }],
    url: fake.url,
    ...sessionOptions,
  });
  open.push({ fake, session });
  return { fake, session };
};

afterEach(async () => {
  for (const { fake, session } of open.splice(0)) {
    session.close();
    await fake.close();
  }
});

describe('createGeminiLiveSession', () => {
  it('sends the setup message first and resolves connect on setupComplete', async () => {
    const { fake, session } = await startPair();
    await session.connect();

    expect(fake.received[0]).toEqual({
      setup: {
        model: 'models/gemini-4-live',
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Aoede' } } },
          thinkingConfig: { thinkingLevel: 'MINIMAL' },
        },
        systemInstruction: { parts: [{ text: 'Sen Vega.' }] },
        tools: [{ functionDeclarations: [{ name: 'delegate', description: 'iş ver', behavior: 'NON_BLOCKING' }] }],
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        sessionResumption: {},
        contextWindowCompression: { slidingWindow: {} },
      },
    });
  });

  it('speaks a TTS catalog voice as Sulafat, which the live models know', async () => {
    const { fake, session } = await startPair({}, { voiceName: 'en-us-enya' });
    await session.connect();

    expect(fake.received[0].setup.generationConfig.speechConfig).toEqual({ voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Sulafat' } } });
  });

  it('connects to AI Studio by default and to the Vertex AI region endpoint with the key in the query', () => {
    const urls = [];
    class RecordingSocket {
      constructor(url) {
        urls.push(url);
      }
      on() {}
    }
    const base = { apiKey: API_KEY, model: 'gemini-3.8-live', voiceName: 'Sulafat', systemInstruction: '', tools: [], WebSocketImpl: RecordingSocket };
    for (const options of [base, { ...base, endpoint: 'vertex', vertexProject: '123', vertexRegion: 'europe-west4' }]) {
      const session = createGeminiLiveSession({ ...options, setupTimeoutMs: 1 });
      session.connect().catch(() => {});
    }

    expect(urls).toEqual([
      `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${API_KEY}`,
      `wss://europe-west4-aiplatform.googleapis.com/ws/google.cloud.aiplatform.v1.LlmBidiService/BidiGenerateContent?key=${API_KEY}`,
    ]);
  });

  it('names the model by its Vertex project path and leaves out the thinking config Vertex refuses', async () => {
    const vertex = { endpoint: 'vertex', vertexProject: '123456789012', vertexRegion: 'us-central1', model: 'gemini-3.8-live' };
    const { fake, session } = await startPair({ vertex: {} }, vertex);
    await session.connect();

    const { setup } = fake.received[0];
    expect(setup.model).toBe('projects/123456789012/locations/us-central1/publishers/google/models/gemini-3.8-live');
    expect(setup.generationConfig).not.toHaveProperty('thinkingConfig');
    expect(setup).toMatchObject({ inputAudioTranscription: {}, outputAudioTranscription: {}, sessionResumption: {} });
    expect(fake.requestUrls[0]).toContain(`key=${API_KEY}`);
  });

  it('asks for a high end-of-speech sensitivity with the chosen silence when one is set', async () => {
    const { fake, session } = await startPair({}, { endOfSpeechMs: 500 });
    await session.connect();

    expect(fake.received[0].setup.realtimeInputConfig).toEqual({
      automaticActivityDetection: { endOfSpeechSensitivity: 'END_SENSITIVITY_HIGH', silenceDurationMs: 500 },
    });
  });

  it('rejects connect with the close code when Vertex does not know the model', async () => {
    const vertex = { endpoint: 'vertex', vertexProject: '123456789012', vertexRegion: 'us-central1', model: 'gemini-4-live' };
    const { session } = await startPair({ vertex: {} }, vertex);

    const error = await session.connect().catch((err) => err);

    expect(error.message).toMatch(/^Gemini Live closed \(1008\): Publisher model .* was not found/);
  });

  it('streams microphone audio as base64 PCM at 16 kHz and speaks back 24 kHz chunks', async () => {
    const { fake, session } = await startPair({ onAudio: () => ({ transcript: 'merhaba', reply: 'Merhaba.' }) });
    await session.connect();
    const audio = [];
    session.on('audio', (chunk) => audio.push(chunk));
    const transcript = nextEvent(session, 'inputTranscript');
    const output = nextEvent(session, 'outputTranscript');
    const done = nextEvent(session, 'turnComplete');

    const pcm = Buffer.from([1, 2, 3, 4]);
    session.sendAudio(pcm);

    expect(await transcript).toEqual({ text: 'merhaba' });
    expect(await output).toEqual({ text: 'Merhaba.' });
    await done;
    expect(fake.received[1]).toEqual({
      realtimeInput: { audio: { data: pcm.toString('base64'), mimeType: 'audio/pcm;rate=16000' } },
    });
    expect(audio).toHaveLength(3);
    expect(audio[0].length).toBe(2400 * 2);
  });

  it('emits tool calls and sends tool responses in the protocol shape', async () => {
    const { fake, session } = await startPair({
      onAudio: () => ({ transcript: 'loglara bak', toolCall: { name: 'delegate', args: { request: 'loglara bak' } } }),
    });
    await session.connect();
    const calls = nextEvent(session, 'toolCall');
    session.sendAudio(Buffer.alloc(4));

    const [call] = await calls;
    expect(call).toMatchObject({ name: 'delegate', args: { request: 'loglara bak' } });

    session.sendToolResponse([{ id: call.id, name: call.name, response: { started: true }, scheduling: 'SILENT' }]);
    await waitFor(() => fake.received.some((message) => message.toolResponse));
    expect(fake.received.find((message) => message.toolResponse)).toEqual({
      toolResponse: { functionResponses: [{ id: call.id, name: 'delegate', response: { started: true }, scheduling: 'SILENT' }] },
    });
  });

  it('sends text as a complete clientContent turn and the fake echoes the quoted line', async () => {
    const { fake, session } = await startPair();
    await session.connect();
    const output = nextEvent(session, 'outputTranscript');

    session.sendText('[ANLATICI] Yalnız şunu aynen söyle: "Loglara bakıyorum."');

    expect(await output).toEqual({ text: 'Loglara bakıyorum.' });
    expect(fake.received[1]).toEqual({
      clientContent: {
        turns: [{ role: 'user', parts: [{ text: '[ANLATICI] Yalnız şunu aynen söyle: "Loglara bakıyorum."' }] }],
        turnComplete: true,
      },
    });
  });

  it('can inject text through realtimeInput.text as the fallback path', async () => {
    const { fake, session } = await startPair();
    await session.connect();
    const output = nextEvent(session, 'outputTranscript');

    session.sendText('"Bitti, anlatıyorum."', { mode: 'realtime' });

    expect(await output).toEqual({ text: 'Bitti, anlatıyorum.' });
    expect(fake.received[1]).toEqual({ realtimeInput: { text: '"Bitti, anlatıyorum."' } });
  });

  it('lets the fake answer a text turn with a tool call and speak the tool response', async () => {
    const { session } = await startPair({
      onText: (text) => (text === 'durum ne' ? { toolCall: { name: 'status' } } : null),
      onToolResponse: ({ response }) => response.summary,
    });
    await session.connect();
    const calls = nextEvent(session, 'toolCall');

    session.sendText('durum ne');
    const [call] = await calls;
    expect(call.name).toBe('status');
    const output = nextEvent(session, 'outputTranscript');
    session.sendToolResponse([{ id: call.id, name: 'status', response: { summary: 'Takipte iş yok.' } }]);

    expect(await output).toEqual({ text: 'Takipte iş yok.' });
  });

  it('reports interruption when new audio arrives while the model is speaking', async () => {
    const { session } = await startPair({ chunkIntervalMs: 200 });
    await session.connect();
    const firstAudio = nextEvent(session, 'audio');
    const interrupted = nextEvent(session, 'interrupted');

    session.sendText('"Uzun bir cümle."');
    await firstAudio;
    session.sendAudio(Buffer.alloc(4));

    await interrupted;
  });

  it('rejects connect with the server reason on depleted credits and never leaks the key', async () => {
    const { session } = await startPair({ failSetup: { code: 1008, reason: 'prepayment credits are depleted' } });
    const closed = nextEvent(session, 'closed');

    const error = await session.connect().catch((err) => err);

    expect(error).toBeInstanceOf(Error);
    expect(error.message).toContain('prepayment credits are depleted');
    expect(error.message).not.toContain(API_KEY);
    const info = await closed;
    expect(info).toEqual({ code: 1008, reason: 'prepayment credits are depleted' });
  });

  it('keeps the newest resumable handle and sends it on the next setup', async () => {
    const { fake, session } = await startPair();
    await session.connect();
    expect(session.resumeHandle).toBeUndefined();
    const done = nextEvent(session, 'turnComplete');
    session.sendText('"Selam."');
    await done;
    await waitFor(() => session.resumeHandle === 'h-1');

    const resumed = createGeminiLiveSession({
      apiKey: API_KEY,
      model: 'gemini-4-live',
      voiceName: 'Aoede',
      systemInstruction: 'Sen Vega.',
      tools: [],
      url: fake.url,
      resumeHandle: session.resumeHandle,
    });
    open.push({ fake, session: resumed });
    await resumed.connect();
    const setups = fake.received.filter((message) => message.setup);
    expect(setups.at(-1).setup.sessionResumption).toEqual({ handle: 'h-1' });
  });

  it('rejects connect when setupComplete never arrives', async () => {
    const { session } = await startPair({ silentSetup: true }, { setupTimeoutMs: 50 });
    await expect(session.connect()).rejects.toThrow('setup timed out');
  });
});
