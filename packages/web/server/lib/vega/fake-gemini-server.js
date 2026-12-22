import http from 'node:http';
import { WebSocketServer } from 'ws';

const OUTPUT_SAMPLE_RATE = 24000;
const CHUNK_SAMPLES = OUTPUT_SAMPLE_RATE / 10;
const CHUNKS_PER_REPLY = 3;

const sineChunk = () => {
  const buffer = Buffer.alloc(CHUNK_SAMPLES * 2);
  for (let i = 0; i < CHUNK_SAMPLES; i += 1) {
    buffer.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / OUTPUT_SAMPLE_RATE) * 8000), i * 2);
  }
  return buffer.toString('base64');
};

const spokenLine = (text) => text.match(/"([^"]+)"\s*$/)?.[1] ?? text;

const VERTEX_MODEL_PATH = /^projects\/[^/]+\/locations\/[^/]+\/publishers\/google\/models\/([^/]+)$/;

// The setup rejections the real Vertex endpoint answers with, recorded against it on 2026-12-20.
const vertexSetupRejection = (setup, models) => {
  const modelName = VERTEX_MODEL_PATH.exec(setup.model ?? '')?.[1];
  if (!modelName) return { code: 1007, reason: `Invalid model name: ${setup.model}` };
  if (!models.includes(modelName)) return { code: 1008, reason: `Publisher model \`${setup.model}\` was not found or your project does not have access to it.` };
  if (setup.generationConfig?.thinkingConfig) {
    return { code: 1007, reason: 'Current project is not allowlisted to customize the thinking level for this model.' };
  }
  return null;
};

/**
 * Protocol-compatible stand-in for the Gemini Live BidiGenerateContent socket, for tests and probes
 * without API credit. `script` shapes the replies:
 *   onAudio(ctx) -> { transcript?, reply?, toolCall?: { name, args } } after each burst of microphone audio
 *   onText(text) -> the same shape for a text turn; without it the turn's quoted line is spoken back
 *   onToolResponse(response) -> string | undefined, spoken back when returned
 *   readAloud(line) -> what is said for a quoted line, to test a reading that drifts
 *   lateToolTurnComplete: closes a tool-call turn only when the next text arrives, as the real server can
 *   failSetup: { code, reason } closes the socket right after setup
 *   silentSetup: never answers setup
 *   chunkIntervalMs: gap between the three 100 ms audio chunks of a reply
 *   vertex: { models? } checks setup the way Vertex AI does (full model path, known model, no thinking config)
 */
export async function startFakeGeminiServer({ port = 0, script = {} } = {}) {
  const received = [];
  const requestUrls = [];
  const sockets = new Set();
  const server = http.createServer((_req, res) => res.writeHead(404).end());
  const wss = new WebSocketServer({ server });
  const audioChunk = sineChunk();
  const chunkIntervalMs = script.chunkIntervalMs ?? 100;
  let turn = 0;
  let callId = 0;

  wss.on('connection', (socket, request) => {
    sockets.add(socket);
    requestUrls.push(request.url);
    let setupDone = false;
    let speaking = null;
    let audioTurnOpen = false;
    let toolTurnOpen = false;

    const send = (payload) => {
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(payload));
    };

    const finishTurn = () => {
      turn += 1;
      send({ serverContent: { turnComplete: true } });
      send({ sessionResumptionUpdate: { newHandle: `h-${turn}`, resumable: true } });
    };

    const stopSpeaking = () => {
      if (!speaking) return false;
      clearTimeout(speaking);
      speaking = null;
      return true;
    };

    const speak = (text) => {
      stopSpeaking();
      let sent = 0;
      const next = () => {
        send({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: audioChunk } }] } } });
        sent += 1;
        if (sent < CHUNKS_PER_REPLY) {
          speaking = setTimeout(next, chunkIntervalMs);
          return;
        }
        speaking = null;
        send({ serverContent: { outputTranscription: { text } } });
        finishTurn();
      };
      speaking = setTimeout(next, 0);
    };

    const answer = (rule) => {
      if (rule.transcript) send({ serverContent: { inputTranscription: { text: rule.transcript } } });
      if (rule.toolCall) {
        callId += 1;
        send({ toolCall: { functionCalls: [{ id: `call-${callId}`, name: rule.toolCall.name, args: rule.toolCall.args ?? {} }] } });
        toolTurnOpen = Boolean(script.lateToolTurnComplete);
        return;
      }
      if (rule.reply) speak(rule.reply);
      else finishTurn();
    };

    const answerText = (text) => {
      if (toolTurnOpen) {
        toolTurnOpen = false;
        finishTurn();
      }
      const rule = text.startsWith('[ANLATICI]') ? null : script.onText?.(text);
      if (rule) answer(rule);
      else speak(script.readAloud?.(spokenLine(text)) ?? spokenLine(text));
    };

    socket.on('message', (data) => {
      let message;
      try {
        message = JSON.parse(data.toString());
      } catch {
        socket.close(1007, 'invalid JSON');
        return;
      }
      received.push(message);

      if (!setupDone) {
        if (!message.setup) {
          socket.close(1007, 'first message must be setup');
          return;
        }
        setupDone = true;
        const rejection = script.failSetup ?? (script.vertex && vertexSetupRejection(message.setup, script.vertex.models ?? ['gemini-3.8-live']));
        if (rejection) {
          // A WebSocket close reason holds at most 123 bytes; the real server cuts its messages there too.
          socket.close(rejection.code, rejection.reason.slice(0, 123));
          return;
        }
        if (!script.silentSetup) send({ setupComplete: {} });
        return;
      }

      const input = message.realtimeInput;
      if (input?.audio) {
        if (stopSpeaking()) {
          send({ serverContent: { interrupted: true } });
          audioTurnOpen = true;
          return;
        }
        if (!audioTurnOpen) {
          audioTurnOpen = true;
          answer(script.onAudio?.({ turn }) ?? { transcript: 'merhaba', reply: 'Merhaba.' });
        }
        return;
      }
      if (input?.audioStreamEnd) {
        audioTurnOpen = false;
        return;
      }
      if (input?.text !== undefined) {
        answerText(input.text);
        return;
      }
      const clientText = message.clientContent?.turns?.[0]?.parts?.[0]?.text;
      if (clientText !== undefined) {
        if (message.clientContent.turnComplete !== false) answerText(clientText);
        return;
      }
      if (message.toolResponse) {
        audioTurnOpen = false;
        for (const response of message.toolResponse.functionResponses ?? []) {
          const reply = script.onToolResponse?.(response);
          if (reply) speak(reply);
        }
      }
    });

    socket.on('close', () => {
      stopSpeaking();
      sockets.delete(socket);
    });
  });

  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  const { port: boundPort } = server.address();

  return {
    url: `ws://127.0.0.1:${boundPort}/live`,
    received,
    requestUrls,
    get connections() {
      return sockets.size;
    },
    broadcast(payload) {
      for (const socket of sockets) socket.send(JSON.stringify(payload));
    },
    dropClients(code = 1011, reason = 'dropped') {
      for (const socket of sockets) socket.close(code, reason);
    },
    async close() {
      for (const socket of sockets) socket.terminate();
      await new Promise((resolve) => wss.close(() => resolve()));
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
