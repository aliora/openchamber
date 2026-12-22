import { EventEmitter } from 'node:events';
import WebSocket from 'ws';

const AI_STUDIO_LIVE_URL =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';
const vertexLiveUrl = (region) =>
  `wss://${region}-aiplatform.googleapis.com/ws/google.cloud.aiplatform.v1.LlmBidiService/BidiGenerateContent`;
const LIVE_FALLBACK_VOICE = 'Sulafat';
// TTS catalog voices (`en-us-enya`, `tr-tr-tutor-1`) exist only for the TTS model; a live model closes setup on them.
const TTS_CATALOG_VOICE = /^[a-z]{2}-[a-z]{2}-/i;
const SETUP_TIMEOUT_MS = 10000;
const INPUT_AUDIO_MIME = 'audio/pcm;rate=16000';

const withKey = (baseUrl, apiKey) =>
  `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}key=${encodeURIComponent(apiKey)}`;

const liveVoiceName = (voiceName) => (TTS_CATALOG_VOICE.test(voiceName) ? LIVE_FALLBACK_VOICE : voiceName);

/**
 * Where the live socket connects and how setup names the model, for the AI Studio or the Vertex AI endpoint.
 * Vertex gets no thinking config: it closes setup with 1007 "not allowlisted to customize the thinking level"
 * on free-tier projects, and it wants the full project path where a short `publishers/...` name also fails 1007.
 */
const resolveLiveTarget = ({ endpoint, model, vertexProject, vertexRegion }) =>
  endpoint === 'vertex'
    ? {
        url: vertexLiveUrl(vertexRegion),
        model: `projects/${vertexProject}/locations/${vertexRegion}/publishers/google/models/${model}`,
      }
    : { url: AI_STUDIO_LIVE_URL, model: `models/${model}`, thinkingConfig: { thinkingLevel: 'MINIMAL' } };

const buildSetup = ({ target, voiceName, endOfSpeechMs, systemInstruction, tools, resumeHandle }) => {
  const generationConfig = {
    responseModalities: ['AUDIO'],
    speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: liveVoiceName(voiceName) } } },
  };
  if (target.thinkingConfig) generationConfig.thinkingConfig = target.thinkingConfig;
  const setup = {
    model: target.model,
    generationConfig,
    systemInstruction: { parts: [{ text: systemInstruction }] },
    tools: [{ functionDeclarations: tools }],
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    sessionResumption: resumeHandle ? { handle: resumeHandle } : {},
    contextWindowCompression: { slidingWindow: {} },
  };
  // Measured on Vertex 2026-12-20: high sensitivity with 300-700 ms answered ~0.5 s sooner than the default
  // and never ended a turn inside a 0.5-0.65 s pause of a Turkish sentence.
  if (endOfSpeechMs) {
    setup.realtimeInputConfig = {
      automaticActivityDetection: { endOfSpeechSensitivity: 'END_SENSITIVITY_HIGH', silenceDurationMs: endOfSpeechMs },
    };
  }
  return { setup };
};

class GeminiLiveSession extends EventEmitter {
  #options;
  #socket = null;
  #resumeHandle;

  constructor(options) {
    super();
    this.#options = options;
    this.#resumeHandle = options.resumeHandle;
  }

  get resumeHandle() {
    return this.#resumeHandle;
  }

  async connect() {
    const { endpoint, vertexProject } = this.#options;
    if (endpoint === 'vertex' && !vertexProject) throw new Error('no Vertex project is set');
    const { apiKey, url, WebSocketImpl = WebSocket, setupTimeoutMs = SETUP_TIMEOUT_MS } = this.#options;
    const target = resolveLiveTarget(this.#options);
    const redact = (text) => String(text ?? '').split(apiKey).join('***');

    return new Promise((resolve, reject) => {
      let settled = false;
      const settle = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      };
      const timer = setTimeout(() => {
        settle(new Error('Gemini Live setup timed out'));
        this.close();
      }, setupTimeoutMs);

      const socket = new WebSocketImpl(withKey(url ?? target.url, apiKey));
      this.#socket = socket;

      socket.on('open', () => {
        this.#send(buildSetup({ ...this.#options, target, resumeHandle: this.#resumeHandle }));
      });
      socket.on('message', (data) => {
        let message;
        try {
          message = JSON.parse(data.toString());
        } catch {
          return;
        }
        if (message.setupComplete) {
          settle();
          return;
        }
        this.#handleServerMessage(message, redact);
      });
      socket.on('error', (error) => {
        const safe = new Error(redact(error?.message || 'Gemini Live connection error'));
        settle(safe);
        this.#emitError(safe);
      });
      socket.on('close', (code, reasonBuffer) => {
        const reason = redact(reasonBuffer?.toString() ?? '');
        if (this.#socket === socket) this.#socket = null;
        settle(new Error(`Gemini Live closed (${code}): ${reason}`));
        this.emit('closed', { code, reason });
      });
    });
  }

  #handleServerMessage(message, redact) {
    const content = message.serverContent;
    if (content) {
      for (const part of content.modelTurn?.parts ?? []) {
        if (part.inlineData?.data) this.emit('audio', Buffer.from(part.inlineData.data, 'base64'));
      }
      if (content.inputTranscription?.text) this.emit('inputTranscript', { text: content.inputTranscription.text });
      if (content.outputTranscription?.text) this.emit('outputTranscript', { text: content.outputTranscription.text });
      if (content.interrupted) this.emit('interrupted');
      if (content.turnComplete) this.emit('turnComplete');
    }
    if (message.toolCall) this.emit('toolCall', message.toolCall.functionCalls ?? []);
    if (message.toolCallCancellation) this.emit('toolCancel', message.toolCallCancellation.ids ?? []);
    if (message.goAway) this.emit('goAway', { timeLeft: message.goAway.timeLeft });
    if (message.usageMetadata) this.emit('usage', message.usageMetadata);
    const update = message.sessionResumptionUpdate;
    if (update?.resumable && update.newHandle) this.#resumeHandle = update.newHandle;
    if (message.error) this.#emitError(new Error(redact(message.error.message || 'Gemini Live error')));
  }

  // An unhandled 'error' event would throw and take the server down; callers learn about failures through `closed` too.
  #emitError(error) {
    if (this.listenerCount('error') > 0) this.emit('error', error);
  }

  #send(payload) {
    if (this.#socket?.readyState !== WebSocket.OPEN) return false;
    this.#socket.send(JSON.stringify(payload));
    return true;
  }

  sendAudio(pcm16k) {
    return this.#send({ realtimeInput: { audio: { data: pcm16k.toString('base64'), mimeType: INPUT_AUDIO_MIME } } });
  }

  sendAudioEnd() {
    return this.#send({ realtimeInput: { audioStreamEnd: true } });
  }

  sendText(text, { turnComplete = true, mode = 'clientContent' } = {}) {
    if (mode === 'realtime') return this.#send({ realtimeInput: { text } });
    return this.#send({ clientContent: { turns: [{ role: 'user', parts: [{ text }] }], turnComplete } });
  }

  sendToolResponse(functionResponses) {
    return this.#send({ toolResponse: { functionResponses } });
  }

  close() {
    const socket = this.#socket;
    this.#socket = null;
    if (!socket) return;
    try {
      socket.close(1000);
    } catch {
      socket.terminate?.();
    }
  }
}

export function createGeminiLiveSession(options) {
  return new GeminiLiveSession(options);
}
