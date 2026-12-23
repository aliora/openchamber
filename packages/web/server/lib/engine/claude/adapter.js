import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { ClaudeProcess } from './claude-process.js';
import { ClaudeInstaller } from './installer.js';
import { guardRule } from '../guard.js';
import { CLAUDE_FALLBACK_CATALOG, claudeModelLimit, readClaudeModels } from './model-catalog.js';
import { createModelCatalog, installedCliIdentity, modelCatalogMethods } from '../model-catalog.js';
import { isString } from '../../shared/guards.js';
import { describeActivity, toCardTool } from './tool-cards.js';
import { cliNeedsShell, runCli } from '../cli-platform.js';
import { resolveClaudeExecutable } from './platform.js';

// The Claude Code engine: runs the official `claude` binary in stream-json mode
// and maps its output to the engine events in ../DOCUMENTATION.md.

const runClaude = (args, options) => {
  const { command, isWindows } = resolveClaudeExecutable();
  const shell = isWindows && (command.endsWith('.cmd') || command.endsWith('.bat'));
  return spawnSync(command, args, { shell, windowsHide: true, ...options });
};

// The default profile keeps .claude.json in the home directory, a named one in its CLAUDE_CONFIG_DIR.
const readCachedAccount = (configDir = os.homedir()) => {
  const claudeJsonPath = path.join(configDir, '.claude.json');
  if (!fs.existsSync(claudeJsonPath)) return null;
  try {
    const account = JSON.parse(fs.readFileSync(claudeJsonPath, 'utf8')).oauthAccount;
    if (!account?.emailAddress) return null;
    const orgType = String(account.organizationType || 'pro').toLowerCase();
    const subscriptionType = ['pro', 'team', 'enterprise'].find((type) => orgType.includes(type)) || 'free';
    return { loggedIn: true, email: account.emailAddress, subscriptionType, authMethod: 'claude.ai' };
  } catch {
    return null;
  }
};

export const getClaudeAuthStatus = async ({ env, isolated = false, run = runCli } = {}) => {
  // Reading ~/.claude.json avoids spawning the CLI on every status check.
  const cached = isolated ? null : readCachedAccount();
  if (cached) return cached;
  // Another CLI starting in the same profile holds it for seconds, so a CLI
  // that did not answer is not proof of a signed-out account.
  const unanswered = (reason) => (isolated && env?.CLAUDE_CONFIG_DIR && readCachedAccount(env.CLAUDE_CONFIG_DIR)) || { loggedIn: false, reason };
  try {
    const res = await run(resolveClaudeExecutable(), ['auth', 'status', '--json'], { timeoutMs: 5000, env });
    const output = (res.stdout || '').trim();
    if (!output) return unanswered(res.error || 'empty_response');
    const data = JSON.parse(output);
    return {
      loggedIn: Boolean(data.loggedIn),
      email: data.email || null,
      subscriptionType: data.subscriptionType || 'unknown',
      authMethod: data.authMethod || 'claude.ai',
    };
  } catch (err) {
    return unanswered(err.message);
  }
};

const claudeLoginProcess = () => {
  const resolved = resolveClaudeExecutable();
  return { command: resolved.command, args: ['auth', 'login'], shell: cliNeedsShell(resolved) };
};

export const logoutClaude = (run = runClaude, { env } = {}) => {
  const res = run(['auth', 'logout'], { encoding: 'utf8', timeout: 5000, env, stdio: ['ignore', 'pipe', 'pipe'] });
  if (res.error || res.status !== 0) {
    throw new Error(`claude auth logout did not finish (${res.error?.message || `exit code ${res.status}`}). Run \`claude auth logout\` in a terminal.`);
  }
};

// The result's usage adds up every model call of the turn, and each call
// re-reads the whole conversation, so its counts grow with every tool call.
// The context the turn ends with is what its last call read and wrote.
const toEngineUsage = (usage, lastCall) => {
  if (!usage) return usage;
  const engineUsage = {
    input: usage.input_tokens || 0,
    output: usage.output_tokens || 0,
    reasoning: usage.thinking_tokens || 0,
    cacheRead: usage.cache_read_input_tokens || 0,
    cacheWrite: usage.cache_creation_input_tokens || 0,
  };
  if (lastCall) {
    engineUsage.total = lastCall.input_tokens + lastCall.cache_read_input_tokens
      + lastCall.cache_creation_input_tokens + lastCall.output_tokens;
  }
  return engineUsage;
};

const SIGNED_OUT_RESULT = /Not logged in|Please run \/login|OAuth token has expired/;

const NOT_SIGNED_IN = {
  type: 'AuthRequired',
  message: 'Claude Code is not signed in, so it cannot answer. Run `claude auth login` in a terminal, or sign in from the setup wizard or Settings → Engines, then send the prompt again.',
};

// The CLI reports an API failure as a `success` result with `is_error` set,
// so both mark a failed turn. Its result text is the CLI's own error message.
const toTurnCompleted = (result, lastCall) => {
  const failed = result.subtype !== 'success' || result.isError;
  const usage = toEngineUsage(result.usage, lastCall);
  if (!failed) return { outcome: 'succeeded', usage };
  const message = isString(result.result) && result.result.trim()
    ? result.result.trim()
    : 'Claude Code ended the turn with an error.';
  if (SIGNED_OUT_RESULT.test(message)) return { outcome: 'failed', usage, error: NOT_SIGNED_IN };
  const type = result.subtype && result.subtype !== 'success' ? result.subtype : 'api_error';
  return { outcome: 'failed', usage, error: { type, message } };
};

/**
 * Claude Code names an MCP tool `mcp__<server>__<tool>`. The tool server's
 * own tools are reported by their own names (`openchamber_render`), which is
 * what the chat renders them by; every other tool keeps Claude's name.
 */
const toolNameMapper = (toolServer) => {
  if (!toolServer) return (name) => name;
  const prefix = `mcp__${toolServer.name}__`;
  return (name) => (isString(name) && name.startsWith(prefix) ? name.slice(prefix.length) : name);
};

const ASK_USER_QUESTION = 'AskUserQuestion';
const EXIT_PLAN_MODE = 'ExitPlanMode';

const askUserQuestionSchema = z.object({
  questions: z.array(z.object({
    question: z.string().min(1),
    header: z.string().optional().catch(undefined),
    options: z.array(z.object({ label: z.string().min(1), description: z.string().optional().catch(undefined) })).catch([]),
    multiSelect: z.boolean().catch(false).default(false),
  })).min(1),
});

const toEngineQuestions = (questions) => questions.map(({ question, header, options, multiSelect }, index) => ({
  id: `q${index}`,
  header,
  question,
  options,
  multiple: multiSelect,
  custom: true,
}));

const permissionSummary = ({ toolName, input, command }) => (toolName === EXIT_PLAN_MODE && isString(input?.plan) ? input.plan : command);

class ClaudeEngineProcess extends EventEmitter {
  constructor(options) {
    super();
    // Claude keeps the transcript under OpenChamber's session id once it has
    // started one, so every later process resumes it.
    const hasTranscript = options.engineState?.transcript === true;
    const transcriptId = options.engineState?.transcriptId ?? (options.handoff ? crypto.randomUUID() : options.sessionId);
    // OpenChamber's own tools keep their limits on the server, so the guard leaves them out.
    const ownPrefix = options.toolServer ? `mcp__${options.toolServer.name}__` : null;
    const guard = options.guarded ? (name, input) => (ownPrefix && String(name).startsWith(ownPrefix) ? null : guardRule(name, input)) : null;
    this.inner = new ClaudeProcess({ ...options, guard, sessionId: transcriptId, resume: hasTranscript || options.resume });
    if (!hasTranscript) {
      const state = transcriptId === options.sessionId ? { transcript: true } : { transcript: true, transcriptId };
      this.inner.once('init', () => this.emit('engine.state', state));
    }
    const toolName = toolNameMapper(options.toolServer);
    this.inner.on('thinking_delta', ({ text }) => this.emit('reasoning.delta', { text }));
    this.inner.on('text_delta', ({ text }) => this.emit('text.delta', { text }));
    const toCard = (name, input) => toCardTool(toolName(name), input);
    this.inner.on('tool_use_start', ({ id, name, input }) => this.emit('tool.started', { id, ...toCard(name, input) }));
    this.inner.on('tool_use', ({ id, name, input }) => this.emit('tool.called', { id, ...toCard(name, input) }));
    this.inner.on('subagent_tool_use', ({ parentId, name, input }) => this.emit('tool.progress', { id: parentId, metadata: { activity: describeActivity(toolName(name), input) } }));
    this.inner.on('tool_result', ({ id, output, isError }) => this.emit('tool.completed', { id, output, isError }));
    this.inner.on('background_tasks', (tasks) => this.emit('background.changed', { tasks }));
    // The first prompt Claude takes opens a turn; one it takes before that
    // turn's result was folded into it, and that result answers both.
    let turnOpen = false;
    const openTurn = () => {
      turnOpen = true;
      this.emit('turn.started');
    };
    this.inner.on('prompt_consumed', () => {
      if (turnOpen) {
        this.emit('prompt.merged');
        return;
      }
      openTurn();
    });
    this.inner.on('call_started', () => {
      if (!turnOpen) openTurn();
    });
    // The last finished model call of the running turn.
    let lastCall = null;
    this.inner.on('call_usage', (usage) => {
      lastCall = usage;
    });
    this.inner.on('result', (result) => {
      turnOpen = false;
      const turnLastCall = lastCall;
      lastCall = null;
      this.emit('turn.completed', toTurnCompleted(result, turnLastCall));
    });
    this.questions = new Map();
    this.inner.on('control_request', (request) => {
      if (request.subtype !== 'can_use_tool') return;
      if (request.toolName === ASK_USER_QUESTION && this.askQuestion(request)) return;
      this.emit('permission.requested', {
        requestId: request.requestId,
        toolName: toolName(request.toolName),
        input: request.input,
        summary: permissionSummary(request),
        guard: guard?.(request.toolName, request.input) ?? undefined,
      });
    });
    this.inner.on('error', (error) => this.emit('error', error));
    this.inner.on('exit', (info) => this.emit('exit', info));
  }

  get isAlive() {
    return this.inner.isAlive;
  }

  get pid() {
    return this.inner.child?.pid ?? null;
  }

  start() {
    return this.inner.start();
  }

  sendUserMessage(text, attachments) {
    this.inner.sendUserMessage(text, attachments);
  }

  respondPermission(requestId, behavior, message) {
    this.inner.sendControlResponse(requestId, behavior, message);
  }

  askQuestion({ requestId, input }) {
    const parsed = askUserQuestionSchema.safeParse(input);
    if (!parsed.success) return false;
    this.questions.set(requestId, { input, questions: parsed.data.questions });
    this.emit('question.requested', { requestId, questions: toEngineQuestions(parsed.data.questions) });
    return true;
  }

  respondQuestion(requestId, answers) {
    const pending = this.questions.get(requestId);
    if (!pending) return;
    this.questions.delete(requestId);
    if (!answers) {
      this.inner.sendPermissionResult(requestId, { behavior: 'deny', message: 'The user dismissed the question without answering.' });
      return;
    }
    const byQuestion = Object.fromEntries(pending.questions.map(({ question }, index) => [question, (answers[`q${index}`] ?? []).join(', ')]));
    this.inner.sendPermissionResult(requestId, { behavior: 'allow', updatedInput: { ...pending.input, answers: byQuestion } });
  }

  setPermissionMode(mode) {
    return this.inner.setPermissionMode(mode);
  }

  abort() {
    return this.inner.abort();
  }
}

export const createClaudeEngine = ({
  installer = new ClaudeInstaller(),
  authStatusProvider = getClaudeAuthStatus,
  readModels = readClaudeModels,
  modelStore = null,
} = {}) => ({
  id: 'claude',
  readAccountModels: ({ env }) => readModels({ env }),
  displayName: 'Claude Code',
  providerID: 'anthropic',
  ...modelCatalogMethods(createModelCatalog({
    id: 'claude',
  readAccountModels: ({ env }) => readModels({ env }),
    read: () => readModels(),
    identify: () => installedCliIdentity(installer),
    fallback: CLAUDE_FALLBACK_CATALOG,
    store: modelStore,
  })),
  // The standard window; the 5.x models on their long window have 1M
  // (model-catalog.js), and answer with up to 128K output tokens.
  limit: { context: 200_000, output: 128_000 },
  modelLimit: claudeModelLimit,
  efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  defaultEffort: 'medium',
  permissionModes: ['manual', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions'],
  defaultPermissionMode: 'auto',
  permissionModeTiers: {
    plan: 'read',
    manual: 'ask',
    dontAsk: 'ask',
    acceptEdits: 'edits',
    auto: 'auto',
    bypassPermissions: 'full',
  },
  // A running Claude takes these through a `set_permission_mode` control
  // request. It refuses bypass unless the process was launched in it, so
  // bypass waits for the next process.
  livePermissionModes: ['manual', 'acceptEdits', 'plan', 'auto', 'dontAsk'],
  dangerousPermissionModes: ['bypassPermissions'],
  installer,
  auth: {
    status: authStatusProvider,
    loginProcess: claudeLoginProcess,
    logout: (options) => logoutClaude(runClaude, options),
    loginCommand: 'claude auth login',
    logoutCommand: 'claude auth logout',
  },
  createProcess: (options) => new ClaudeEngineProcess(options),
});
