import { readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

import { describeFailure, sendAndWait } from './errors.js';
import { LOCAL_HOST_ID } from './hosts.js';

const BRAIN_TIMEOUT_MS = 15000;
const LIMIT_RETRY_MS = 3000;
const MAX_TURNS = 20;
const WARM_UP_PROMPT = 'Hazırlık turu, kullanıcı henüz konuşmadı. Yalnız {"say": "", "tool": null} dön.';

// Read when Vega starts, so its own session ids are known before the first turn (an account switch needs them).
const readState = (stateFile) => {
  try {
    return JSON.parse(readFileSync(stateFile, 'utf8'));
  } catch {
    return {};
  }
};

/**
 * The fallback engine's brain: one long-lived small-model session on the local host, separate from the
 * manager. A warm session answers a turn in about a second, where a one-shot `claude -p` call pays the CLI
 * start-up on every turn. It runs without tools in an asking permission mode, so every answer is text the
 * fallback session parses. The session survives sleep and is replaced after `maxTurns` turns, so its
 * context stays small.
 */
export function createFallbackBrain({
  hosts,
  directory,
  stateFile,
  model = 'anthropic/haiku',
  title = 'Vega Beyin',
  warmUpPrompt = WARM_UP_PROMPT,
  maxTurns = MAX_TURNS,
  timeoutMs = BRAIN_TIMEOUT_MS,
  limitRetryMs = LIMIT_RETRY_MS,
  setTimeout: schedule = setTimeout,
  clearTimeout: unschedule = clearTimeout,
}) {
  let state = readState(stateFile);
  // In memory only: after a server restart the engine process behind the session is cold again.
  let warmedSessionId = null;
  // Turns run one after another; a warm-up and the first real turn must not create two sessions.
  let queue = Promise.resolve();

  const saveState = async () => {
    await fs.mkdir(path.dirname(stateFile), { recursive: true });
    await fs.writeFile(stateFile, `${JSON.stringify(state)}\n`, { mode: 0o600 });
  };

  const sessionExists = async (sessionId) => {
    try {
      await hosts.execute(LOCAL_HOST_ID, 'session.status', { sessionId });
      return true;
    } catch {
      return false;
    }
  };

  const ensureSession = async () => {
    if (state.sessionId && state.noTools && state.turns < maxTurns && (await sessionExists(state.sessionId))) {
      await hosts.adoptSession?.(LOCAL_HOST_ID, state.sessionId, directory);
      return state;
    }
    const created = await hosts.createRestrictedSession(LOCAL_HOST_ID, { directory, title, model, noTools: true });
    state = { sessionId: created.sessionId, turns: 0, noTools: true };
    await saveState();
    return state;
  };

  const withTimeout = (promise) => {
    let timer;
    const timeout = new Promise((_resolve, reject) => {
      timer = schedule(() => reject(new Error('brain timeout')), timeoutMs);
    });
    return Promise.race([promise, timeout]).finally(() => unschedule(timer));
  };

  // A fresh session gets the rules and the recent conversation once; later turns carry only the new line.
  const send = async ({ system, prompt, history = [] }) => {
    const session = await ensureSession();
    const message = session.turns === 0 ? [system, '', ...history, prompt].join('\n') : prompt;
    const ask = () => withTimeout(sendAndWait(hosts, LOCAL_HOST_ID, { sessionId: session.sessionId, prompt: message, timeoutSec: Math.ceil(timeoutMs / 1000) }));
    let reply;
    try {
      reply = await ask();
    } catch (error) {
      // With Settings → Engines → When a limit is reached on, the engine moves the session to the next account
      // right after the failed turn; one retry a moment later answers from there.
      if (describeFailure(error?.message).kind !== 'quota') throw error;
      await new Promise((resolve) => schedule(resolve, limitRetryMs));
      reply = await ask();
    }
    session.turns += 1;
    await saveState();
    return reply;
  };

  const enqueue = (task) => {
    const run = queue.then(task, task);
    queue = run.catch(() => {});
    return run;
  };

  return {
    get sessionId() {
      return state?.sessionId ?? null;
    },

    /** Opens the session and spends one empty turn on it, so the user's first sentence finds it warm. */
    warm({ system }) {
      return enqueue(async () => {
        if (warmedSessionId && warmedSessionId === state?.sessionId && state.turns < maxTurns) return;
        await send({ system, prompt: warmUpPrompt });
        warmedSessionId = state.sessionId;
      });
    },

    think({ system, text, history }) {
      return enqueue(() => send({ system, prompt: `Kullanıcı: ${text}`, history }));
    },
  };
}
