#!/usr/bin/env node
/**
 * A stand-in for the Vega broker, for working on the Vega UI without
 * Gemini or the real broker.
 *
 * It listens on --port, answers WebSocket upgrades on /api/vega/ws with the
 * broker protocol (scripted, see SCENARIOS) and passes every other request
 * and socket through to the OpenChamber server on --upstream. Point the UI at
 * --port: `OPENCHAMBER_PORT=<port> bunx vite --port 5185` in packages/web, or
 * open http://127.0.0.1:<port> when the upstream serves a built UI.
 *
 *   node packages/web/scripts/vega-fake-broker.mjs --port 3105 --upstream 3106 --scenario mockup
 *
 * Scenarios:
 *   empty      listening, nothing said yet, no jobs
 *   mockup     the conversation, jobs and critical approval of the design mockup
 *   voice-off  like mockup, with voice unavailable (Gemini credits exhausted)
 *
 * Typed text is echoed as a user line and answered after a short think, with
 * a second of tone as Vega's voice. wake/sleep/interrupt/approve/answer move
 * the state the way the broker does.
 */
import http from 'node:http';
import net from 'node:net';
import { parseArgs } from 'node:util';

import { WebSocketServer } from 'ws';

const { values: options } = parseArgs({
  options: {
    port: { type: 'string', default: '3105' },
    upstream: { type: 'string', default: '3106' },
    scenario: { type: 'string', default: 'mockup' },
  },
});

const PORT = Number(options.port);
const UPSTREAM_PORT = Number(options.upstream);
const UPSTREAM_HOST = '127.0.0.1';
const VEGA_PATH = '/api/vega/ws';
const PLAYBACK_RATE = 24_000;
const MIC_BYTES_PER_SECOND = 16_000 * 2;

const minutesAgo = (minutes) => Date.now() - minutes * 60_000;

const criticalPush = {
  id: 'perm-1',
  jobId: 'job-zone',
  kind: 'permission',
  title: 'bash',
  detail: 'git push origin feat/barrier',
  critical: true,
};

const mockupJobs = () => [
  { id: 'job-gate', hostId: 'pi5', hostLabel: 'Pi5', sessionId: 'ses_gate', title: 'gate log incelemesi', status: 'done', startedAt: minutesAgo(3), endedAt: minutesAgo(3) + 108_000 },
  { id: 'job-zone', hostId: 'local', hostLabel: 'Mac', sessionId: 'ses_zone', title: 'zone barrier fix', status: 'waiting', startedAt: minutesAgo(4), pending: criticalPush },
  { id: 'job-dash', hostId: 'msi', hostLabel: 'MSI', sessionId: 'ses_dash', title: 'dash-peak build', status: 'running', startedAt: minutesAgo(12) },
];

const mockupTranscript = [
  { role: 'user', text: "Vega, Pi5'te gate loglarına bak" },
  { role: 'vega', text: 'Bir bakayım.' },
  { role: 'narrator', text: 'Loglara bakıyorum.' },
  { role: 'narrator', text: 'Bu biraz sürecek, bitince söylerim.' },
  { role: 'user', text: 'bu arada zone testleri ne durumda?' },
  { role: 'vega', text: 'Zone testleri oturumu 4 dakikadır çalışıyor, henüz bitmedi.' },
  { role: 'vega', text: "Bitti, anlatıyorum. Pi5 gate logunda son bir saatte 3 POS zaman aşımı var, en sonuncusu 00:41'de. Ayrıntıyı ekranda açtım." },
];

const SCENARIOS = {
  empty: { voiceAvailable: true, reason: undefined, transcript: [], jobs: () => [], pending: null, partial: null },
  mockup: { voiceAvailable: true, reason: undefined, transcript: mockupTranscript, jobs: mockupJobs, pending: criticalPush, partial: 'onayla' },
  'voice-off': { voiceAvailable: false, reason: 'Gemini kredisi yok', transcript: mockupTranscript, jobs: mockupJobs, pending: criticalPush, partial: null },
};

const scenario = SCENARIOS[options.scenario];
if (!scenario) {
  console.error(`Unknown scenario "${options.scenario}". Known: ${Object.keys(SCENARIOS).join(', ')}`);
  process.exit(1);
}

const tone = (seconds) => {
  const samples = Math.floor(PLAYBACK_RATE * seconds);
  const pcm = new Int16Array(samples);
  for (let index = 0; index < samples; index += 1) {
    pcm[index] = Math.round(Math.sin((2 * Math.PI * 220 * index) / PLAYBACK_RATE) * 0x0800);
  }
  return Buffer.from(pcm.buffer);
};

const createSession = (socket) => {
  let lineId = 0;
  let voiceState = 'asleep';
  let jobs = scenario.jobs();
  let pending = scenario.pending;
  let micBytes = 0;
  let micLineId = null;
  const timers = new Set();

  const send = (message) => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
  };
  const later = (milliseconds, action) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      action();
    }, milliseconds);
    timers.add(timer);
  };
  const setState = (state) => {
    voiceState = state;
    const message = { type: 'state', state, voiceAvailable: scenario.voiceAvailable };
    if (scenario.reason) message.reason = scenario.reason;
    send(message);
  };
  const say = (role, text, final = true, id = `line-${(lineId += 1)}`) => {
    send({ type: 'transcript', role, text, final, id });
    return id;
  };

  const reply = (text) => {
    setState('thinking');
    later(700, () => {
      say('vega', text);
      if (!scenario.voiceAvailable) {
        setState('listening');
        return;
      }
      setState('speaking');
      const audio = tone(1);
      const frame = PLAYBACK_RATE * 2 * 0.1;
      for (let offset = 0; offset < audio.length; offset += frame) {
        if (socket.readyState === socket.OPEN) socket.send(audio.subarray(offset, offset + frame));
      }
      later(1_100, () => {
        if (voiceState === 'speaking') setState('listening');
      });
    });
  };

  const settle = (itemId, outcome) => {
    jobs = jobs.map((job) => (job.pending?.id === itemId ? { ...job, status: 'running', pending: undefined } : job));
    if (pending?.id === itemId) pending = null;
    send({ type: 'jobs', jobs });
    send({ type: 'pending', item: pending });
    say('narrator', outcome);
  };

  const handlers = {
    hello: () => {
      setState(scenario.voiceAvailable ? 'listening' : 'asleep');
      for (const line of scenario.transcript) say(line.role, line.text);
      if (scenario.partial) say('user', scenario.partial, false);
      send({ type: 'jobs', jobs });
      send({ type: 'pending', item: pending });
    },
    wake: () => {
      setState('connecting');
      later(500, () => setState('listening'));
    },
    sleep: () => setState('asleep'),
    interrupt: () => {
      send({ type: 'audio.flush' });
      setState('listening');
    },
    text: (message) => {
      say('user', message.text);
      reply(`Tamam, not aldım: ${message.text}`);
    },
    approve: (message) => settle(message.itemId, message.decision === 'approve' ? 'Onay gönderildi.' : 'Reddedildi.'),
    answer: (message) => settle(message.itemId, `Cevap gönderildi: ${message.answer}`),
  };

  socket.on('message', (data, isBinary) => {
    if (isBinary) {
      micBytes += data.length;
      micLineId = say('user', `(ses ${(micBytes / MIC_BYTES_PER_SECOND).toFixed(1)} sn)`, false, micLineId ?? undefined);
      return;
    }
    let message;
    try {
      message = JSON.parse(String(data));
    } catch {
      send({ type: 'error', message: 'Malformed JSON' });
      return;
    }
    const handler = handlers[message.type];
    if (handler) handler(message);
    else send({ type: 'error', message: `Unknown message type: ${message.type}` });
  });
  socket.on('close', () => {
    for (const timer of timers) clearTimeout(timer);
  });
};

const proxyRequest = (request, response) => {
  const upstream = http.request(
    { host: UPSTREAM_HOST, port: UPSTREAM_PORT, method: request.method, path: request.url, headers: request.headers },
    (upstreamResponse) => {
      response.writeHead(upstreamResponse.statusCode ?? 502, upstreamResponse.headers);
      upstreamResponse.pipe(response);
    },
  );
  upstream.on('error', (error) => {
    response.writeHead(502, { 'content-type': 'text/plain' });
    response.end(`Upstream unavailable: ${error.message}`);
  });
  request.pipe(upstream);
};

const proxyUpgrade = (request, socket, head) => {
  const upstream = net.connect(UPSTREAM_PORT, UPSTREAM_HOST, () => {
    const headerLines = [];
    for (let index = 0; index < request.rawHeaders.length; index += 2) {
      headerLines.push(`${request.rawHeaders[index]}: ${request.rawHeaders[index + 1]}`);
    }
    upstream.write(`${request.method} ${request.url} HTTP/${request.httpVersion}\r\n${headerLines.join('\r\n')}\r\n\r\n`);
    if (head.length > 0) upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  const close = () => {
    upstream.destroy();
    socket.destroy();
  };
  upstream.on('error', close);
  socket.on('error', close);
};

const vegaSockets = new WebSocketServer({ noServer: true });
vegaSockets.on('connection', createSession);

const server = http.createServer(proxyRequest);
server.on('upgrade', (request, socket, head) => {
  if (new URL(request.url ?? '/', 'http://localhost').pathname === VEGA_PATH) {
    vegaSockets.handleUpgrade(request, socket, head, (client) => vegaSockets.emit('connection', client, request));
    return;
  }
  proxyUpgrade(request, socket, head);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[vega-fake-broker] :${PORT} -> OpenChamber :${UPSTREAM_PORT}, scenario "${options.scenario}"`);
});
