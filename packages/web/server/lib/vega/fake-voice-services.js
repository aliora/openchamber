import http from 'node:http';
import { WebSocketServer } from 'ws';

/** 100 ms of 24 kHz PCM16. */
const SOUND = Buffer.alloc(4800, 1);

/**
 * Stand-in for ElevenLabs (hearing, its single-use codes and speech) and for Google's live transcription, over real
 * sockets. `behaviour` changes while it runs:
 * `scribe` and `google`: `{ text, partial?, refuse?, dropAfter?, mute? }`, `dialogue`: `{ refuse?, mute?, paid?, slow?, dropAfterSound? }`,
 * `token`: `{ status, body }`. `refuse` is the HTTP answer to the connection, `mute` never answers.
 */
export async function startFakeVoiceServices(behaviour = {}) {
  const seen = { scribe: [], google: [], dialogue: [], tokens: 0, open: 0 };
  const server = http.createServer((request, response) => {
    if (request.url !== '/v1/single-use-token/realtime_scribe') {
      response.writeHead(404).end();
      return;
    }
    seen.tokens += 1;
    const { status = 200, body = { token: `once-${seen.tokens}` } } = behaviour.token ?? {};
    response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  });
  const sockets = new WebSocketServer({ noServer: true });

  const serveScribe = (socket, connection) => {
    const script = behaviour.scribe ?? {};
    const send = (message) => socket.send(JSON.stringify(message));
    let chunks = 0;
    if (!script.mute) send({ message_type: 'session_started', session_id: 's' });
    socket.on('message', (data) => {
      const message = JSON.parse(data.toString());
      connection.audio.push(Buffer.from(message.audio_base_64, 'base64'));
      if (message.commit) {
        connection.committed = true;
        if (!script.noAnswer) send({ message_type: 'committed_transcript', text: script.text ?? '' });
        return;
      }
      chunks += 1;
      if (script.partial) send({ message_type: 'partial_transcript', text: script.partial });
      if (script.dropAfter === chunks) send({ message_type: script.dropWith ?? 'transcriber_error', error: 'gone' });
    });
  };

  const serveGoogle = (socket, connection) => {
    const script = behaviour.google ?? {};
    const send = (message) => socket.send(JSON.stringify(message));
    socket.on('message', (data) => {
      const { setup, realtimeInput } = JSON.parse(data.toString());
      if (setup) {
        connection.setup = setup;
        if (!script.mute) send({ setupComplete: {} });
      }
      if (realtimeInput?.audio) {
        connection.audio.push(Buffer.from(realtimeInput.audio.data, 'base64'));
        if (script.partial) send({ serverContent: { interimInputTranscription: { text: script.partial } } });
        // Google may close the sentence at a pause, before the audio ends, and then say nothing more.
        if (script.early && connection.audio.length === 1) send({ serverContent: { inputTranscription: { text: script.text }, generationComplete: true } });
      }
      if (realtimeInput?.audioStreamEnd) {
        connection.committed = true;
        if (!script.early && !script.noAnswer) send({ serverContent: { inputTranscription: { text: script.text ?? '' }, generationComplete: true } });
      }
    });
  };

  const serveDialogue = (socket, connection) => {
    const send = (message) => socket.send(JSON.stringify(message));
    socket.on('message', (data) => {
      const script = behaviour.dialogue ?? {};
      const { voices, inputs } = JSON.parse(data.toString());
      if (voices) connection.voices = voices;
      if (!inputs) return;
      connection.lines.push(inputs[0].text);
      if (script.paid) {
        socket.close(1008, 'paid_plan_required');
        return;
      }
      if (script.mute) return;
      send({ audio: SOUND.toString('base64'), is_final: null });
      if (script.dropAfterSound) socket.terminate();
      else if (!script.slow) send({ audio: '', is_final_audio_for_turn: true });
    });
  };

  server.on('upgrade', (request, socket, head) => {
    const { pathname, searchParams } = new URL(request.url, 'http://fake');
    const kind = pathname.includes('speech-to-text') ? 'scribe' : pathname.includes('text-to-dialogue') ? 'dialogue' : 'google';
    const connection = { kind, query: searchParams, key: request.headers['xi-api-key'], audio: [], lines: [], committed: false, closed: false };
    seen[kind].push(connection);
    const refuse = behaviour[kind]?.refuse;
    if (refuse) {
      socket.end(`HTTP/1.1 ${refuse.status} Refused\r\nContent-Length: ${Buffer.byteLength(refuse.body)}\r\nConnection: close\r\n\r\n${refuse.body}`);
      return;
    }
    sockets.handleUpgrade(request, socket, head, (ws) => {
      seen.open += 1;
      ws.on('close', () => {
        connection.closed = true;
        seen.open -= 1;
      });
      ({ scribe: serveScribe, google: serveGoogle, dialogue: serveDialogue })[kind](ws, connection);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    behaviour,
    seen,
    url: `http://127.0.0.1:${port}`,
    googleUrl: `ws://127.0.0.1:${port}/google`,
    async close() {
      for (const socket of sockets.clients) socket.terminate();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

export const heardBytes = ({ audio }) => audio.reduce((sum, chunk) => sum + chunk.length, 0);
