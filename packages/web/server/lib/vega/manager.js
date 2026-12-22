import { readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

import { sendAndWait } from './errors.js';
import { LOCAL_HOST_ID } from './hosts.js';
import { buildDecisionPrompt, buildManagerRules, buildMemoryPrompt, buildSummaryPrompt } from './manager-prompt.js';
import { readCompanionMemory, writeCompanionMemory } from './memory.js';

const MANAGER_TIMEOUT_MS = 90000;
const MAX_SUMMARY_CHARS = 400;
const NOT_UNDERSTOOD = { say: 'Bunu anlayamadım, tekrar söyler misin?', actions: [] };
const DECISION_TYPES = new Set(['session.create', 'session.send', 'status', 'none']);
const decisionSchema = z.object({
  say: z.string(),
  actions: z.array(z.looseObject({ type: z.string() })),
});
const memorySchema = z.object({ memory: z.object({ card: z.string().default(''), threads: z.string().default('') }) });

const lastJsonBlock = (text) => {
  const blocks = [...String(text ?? '').matchAll(/```json\s*([\s\S]*?)```/g)];
  if (blocks.length === 0) return null;
  try {
    return JSON.parse(blocks.at(-1)[1]);
  } catch {
    return null;
  }
};

/** The last ```json block of the manager's reply as a decision, or the "did not understand" decision. */
export function parseDecision(text) {
  const parsed = decisionSchema.safeParse(lastJsonBlock(text));
  if (!parsed.success) return NOT_UNDERSTOOD;
  return { say: parsed.data.say.trim(), actions: parsed.data.actions.filter((action) => DECISION_TYPES.has(action.type)) };
}

/** A spoken summary cut to `max` characters at the last sentence end, or failing that the last word, never mid-word. */
export function clipSummary(text, max = MAX_SUMMARY_CHARS) {
  const trimmed = String(text ?? '').trim();
  if (trimmed.length <= max) return trimmed;
  const head = trimmed.slice(0, max + 1);
  const sentenceEnd = Math.max(...['. ', '! ', '? ', '… ', '.\n', '!\n', '?\n'].map((mark) => head.lastIndexOf(mark)));
  if (sentenceEnd > max / 2) return head.slice(0, sentenceEnd + 1);
  const wordEnd = head.lastIndexOf(' ', max - 1);
  return `${(wordEnd > 0 ? head.slice(0, wordEnd) : trimmed.slice(0, max - 1)).replace(/[\s,;:–-]+$/, '')}…`;
}

const isInside = (directory, root) => directory === root || directory.startsWith(`${root.replace(/\/+$/, '')}/`);

const nonEmpty = (value) => String(value ?? '').trim().length > 0;

// "Pi5'te", "pi 5 de" and "PI5" all contain the host's name once case, spaces and punctuation are gone;
// Turkish lower-casing turns "I" into "ı", so it is folded back to "i".
const spokenForm = (text) => String(text ?? '').toLocaleLowerCase('tr').replaceAll('ı', 'i').replace(/[^\p{L}\p{N}]+/gu, '');

const isNamedIn = (request, host) => {
  const said = spokenForm(request);
  return [host.id, host.label].map(spokenForm).some((name) => name && said.includes(name));
};

const rejectAction = (action, { hostIds, hostsById, projectsByHost, trackedSessions, request, defaultHostId }) => {
  if (action.type === 'status' || action.type === 'none') return null;
  if (!hostIds.has(action.host)) return `bilinmeyen host: ${action.host}`;
  if (!nonEmpty(action.prompt)) return 'iş metni boş';
  if (action.type === 'session.create') {
    const chosen = hostsById.get(action.host);
    if (defaultHostId && action.host !== defaultHostId && !isNamedIn(request, chosen)) {
      return `${chosen.label} denmedi; yeni iş varsayılan olarak ${hostsById.get(defaultHostId)?.label ?? defaultHostId} üzerinde açılır`;
    }
    const directory = String(action.directory ?? '');
    if (!path.isAbsolute(directory)) return 'klasör mutlak yol değil';
    const projects = projectsByHost[action.host] ?? [];
    if (!projects.some((project) => isInside(path.resolve(directory), project.path))) {
      return `${directory} bu host'un projelerinde yok`;
    }
    return null;
  }
  const tracked = trackedSessions.some((job) => job.hostId === action.host && job.sessionId === action.sessionId);
  return tracked ? null : "bu oturum Vega'nın izlediği bir iş değil";
};

/**
 * Splits a decision into actions the broker may run and actions it must refuse: known host, a directory
 * inside that host's configured projects, sends only to sessions Vega follows, and new work only on the
 * default host unless the request names another one.
 */
export function validateDecision(decision, { hosts, projectsByHost, trackedSessions, request = '', defaultHostId = null }) {
  const hostsById = new Map(hosts.map((host) => [host.id, host]));
  const context = {
    hostIds: new Set(hostsById.keys()),
    hostsById,
    projectsByHost,
    trackedSessions,
    request,
    defaultHostId: hostsById.has(defaultHostId) ? defaultHostId : null,
  };
  const actions = [];
  const rejected = [];
  for (const action of decision.actions) {
    const reason = rejectAction(action, context);
    if (reason) rejected.push({ action, reason });
    else actions.push(action);
  }
  return { say: decision.say, actions, rejected };
}

// Read when Vega starts, so its own session ids are known before the first turn (an account switch needs them).
const readState = (stateFile) => {
  try {
    return JSON.parse(readFileSync(stateFile, 'utf8'));
  } catch {
    return {};
  }
};

/**
 * Vega's manager: one long-lived Claude session on the local host that turns a spoken request into a
 * structured decision. It runs without tools in an asking permission mode, so every answer is text the
 * broker validates and executes.
 */
export function createManager({
  hosts,
  model = 'anthropic/opus',
  directory,
  stateFile,
  vaultDir,
  timeoutMs = MANAGER_TIMEOUT_MS,
  setTimeout: schedule = setTimeout,
  clearTimeout: unschedule = clearTimeout,
  now = () => new Date(),
}) {
  let state = readState(stateFile);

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
    // A session from before tool-less sessions may still hold tools or the user's whole setup, so it is replaced once.
    if (state.sessionId && state.noTools && (await sessionExists(state.sessionId))) {
      await hosts.adoptSession?.(LOCAL_HOST_ID, state.sessionId, directory);
      return state;
    }
    const created = await hosts.createRestrictedSession(LOCAL_HOST_ID, { directory, title: 'Vega Yönetici', model, noTools: true });
    state = { sessionId: created.sessionId, primed: false, noTools: true };
    await saveState();
    return state;
  };

  const withTimeout = (promise) => {
    let timer;
    const timeout = new Promise((_resolve, reject) => {
      timer = schedule(() => reject(new Error('manager timeout')), timeoutMs);
    });
    return Promise.race([promise, timeout]).finally(() => unschedule(timer));
  };

  const ask = async (prompt) => {
    const session = await ensureSession();
    let message = prompt;
    if (!session.primed) {
      message = `${buildManagerRules({ memory: await readCompanionMemory(vaultDir) })}\n\n${prompt}`;
    }
    const sent = sendAndWait(hosts, LOCAL_HOST_ID, { sessionId: session.sessionId, prompt: message, timeoutSec: Math.ceil(timeoutMs / 1000) });
    const reply = await withTimeout(sent).catch((error) => {
      throw /did not become idle/.test(error.message) ? new Error('manager timeout') : error;
    });
    if (!session.primed) {
      session.primed = true;
      await saveState();
    }
    return reply;
  };

  return {
    get sessionId() {
      return state?.sessionId ?? null;
    },

    async decide(request, { hosts: hostList, projectsByHost, jobs, defaultHostId = null }) {
      const reply = await ask(buildDecisionPrompt({ request, hosts: hostList, projectsByHost, jobs, defaultHostId }));
      return validateDecision(parseDecision(reply), { hosts: hostList, projectsByHost, trackedSessions: jobs, request, defaultHostId });
    },

    async summarize(job, resultText) {
      const reply = await ask(buildSummaryPrompt({ job, resultText }));
      return clipSummary(reply);
    },

    /** Writes the conversation's card to the vault and returns it as `summary`, the next conversation's context. */
    async rememberConversation(conversation) {
      const parsed = memorySchema.safeParse(lastJsonBlock(await ask(buildMemoryPrompt({ conversation }))));
      if (!parsed.success) return { skipped: 'manager returned no memory block' };
      const { memory } = parsed.data;
      const written = await writeCompanionMemory({ vaultDir, memory, sessionId: state.sessionId, now }).catch((error) => ({ error: error.message }));
      return { ...written, summary: memory.card.trim() };
    },
  };
}
