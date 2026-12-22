#!/usr/bin/env node
// Probes the real Gemini Live API once: a short Turkish line, a tool call, and both text injection paths.
// Usage: GEMINI_API_KEY=... node scripts/vega-live-probe.mjs [output.json]
// Pass VEGA_PROBE_URL to aim it at the fake server instead.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { createGeminiLiveSession } from '../server/lib/vega/gemini-live.js';

const outputPath = path.resolve(process.argv[2] ?? 'vega-live-probe.json');
const apiKey = process.env.GEMINI_API_KEY;
const STEP_TIMEOUT_MS = 20000;

const PROBE_TOOL = {
  name: 'get_server_time',
  description: 'Sunucunun saatini döndürür. Kullanıcı saati sorarsa çağır.',
  parameters: { type: 'OBJECT', properties: {} },
};

const report = {
  startedAt: new Date().toISOString(),
  model: process.env.VEGA_PROBE_MODEL ?? 'gemini-4-live',
  voice: process.env.VEGA_PROBE_VOICE ?? 'en-us-enya',
  target: process.env.VEGA_PROBE_URL ? 'custom' : 'gemini',
  steps: [],
};

const finish = async (exitCode) => {
  report.finishedAt = new Date().toISOString();
  await mkdir(path.dirname(outputPath), { recursive: true });
  await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`probe written to ${outputPath}`);
  process.exit(exitCode);
};

const collectTurn = (session, trigger) =>
  new Promise((resolve) => {
    const started = Date.now();
    const result = { audioBytes: 0, firstAudioMs: null, transcript: '', toolCalls: [], turnComplete: false };
    const onAudio = (chunk) => {
      result.firstAudioMs ??= Date.now() - started;
      result.audioBytes += chunk.length;
    };
    const onText = ({ text }) => {
      result.transcript += text;
    };
    const onTool = (calls) => {
      result.toolCalls.push(...calls);
      cleanup();
      resolve(result);
    };
    const onDone = () => {
      result.turnComplete = true;
      cleanup();
      resolve(result);
    };
    const timer = setTimeout(() => {
      result.timedOut = true;
      cleanup();
      resolve(result);
    }, STEP_TIMEOUT_MS);
    const cleanup = () => {
      clearTimeout(timer);
      session.off('audio', onAudio);
      session.off('outputTranscript', onText);
      session.off('toolCall', onTool);
      session.off('turnComplete', onDone);
      result.elapsedMs = Date.now() - started;
    };
    session.on('audio', onAudio);
    session.on('outputTranscript', onText);
    session.on('toolCall', onTool);
    session.on('turnComplete', onDone);
    trigger();
  });

if (!apiKey) {
  report.steps.push({ step: 'connect', ok: false, error: 'GEMINI_API_KEY is not set' });
  await finish(1);
}

const session = createGeminiLiveSession({
  apiKey,
  model: report.model,
  voiceName: report.voice,
  languageCode: 'tr-TR',
  systemInstruction: 'Sen Vega adlı Türkçe konuşan bir sesli asistansın. Kısa konuş.',
  tools: [PROBE_TOOL],
  url: process.env.VEGA_PROBE_URL,
});
const closes = [];
session.on('closed', (info) => closes.push(info));
session.on('error', () => {});

try {
  const started = Date.now();
  await session.connect();
  report.steps.push({ step: 'connect', ok: true, elapsedMs: Date.now() - started });
} catch (error) {
  report.steps.push({ step: 'connect', ok: false, error: error.message, closes });
  report.creditsDepleted = /credit|prepayment|402/i.test(error.message);
  await finish(0);
}

const runStep = async (step, trigger, check) => {
  const result = await collectTurn(session, trigger);
  report.steps.push({ step, ok: check(result), ...result });
  return result;
};

await runStep(
  'speak-turkish',
  () => session.sendText('Bana Türkçe tek kısa cümleyle merhaba de.'),
  (r) => r.audioBytes > 0,
);

const toolTurn = await runStep(
  'tool-call',
  () => session.sendText('Sunucunun saati kaç? Aracı kullan.'),
  (r) => r.toolCalls.length > 0,
);
const call = toolTurn.toolCalls[0];
if (call) {
  await runStep(
    'tool-response',
    () => session.sendToolResponse([{ id: call.id, name: call.name, response: { time: new Date().toISOString() } }]),
    (r) => r.audioBytes > 0,
  );
}

const NARRATOR_LINE = 'Loglara bakıyorum.';
const injection = (line) => `[ANLATICI] Yalnız şunu, kelimesi kelimesine ve başka bir şey eklemeden söyle: "${line}"`;

await runStep(
  'inject-clientContent',
  () => session.sendText(injection(NARRATOR_LINE)),
  (r) => r.audioBytes > 0,
);
await runStep(
  'inject-realtimeInput.text',
  () => session.sendText(injection('Bitti, anlatıyorum.'), { mode: 'realtime' }),
  (r) => r.audioBytes > 0,
);

report.resumeHandleReceived = Boolean(session.resumeHandle);
report.closes = closes;
session.close();
await finish(0);
