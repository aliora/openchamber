import crypto from 'node:crypto';
import { createTurnTranslator } from './turn-translator.js';
import { toPermissionRequest } from './permission-request.js';
import { toQuestionAnswers, toQuestionForm, withOriginNote, withoutOriginNote } from './question-form.js';
import { buildHandoffPrompt } from './handoff.js';
import { prepareAttachmentsForEngine } from './attachment-delivery.js';
import { toWireFiles } from './wire-messages.js';
import { buildOriginNote, isSlashCommand } from './prompt-origin.js';
import { AccountError } from './accounts.js';

// Owns the live CLI process of each session and the queue of prompts it is
// answering. The process is engine-specific; everything here is shared.
//
// A CLI answers prompts in the order it received them, so events always belong
// to the oldest unfinished turn. A process that exits or fails mid-turn ends
// every queued turn as failed, and partial output is still persisted.
//
// The session's live status follows OpenCode 2.x execution events: one
// `session.execution.started` when a prompt is accepted, and exactly one of
// `succeeded`, `failed` or `interrupted` once the queue drains and no
// background work remains. The UI and the host's status map read only these,
// so every path that ends a turn sends one.
//
// `toolServer` is optional and injected (DOCUMENTATION.md, *Tool server*):
// each process gets its own grant to OpenChamber's tools, revoked when the
// process ends. This module never sees how the tools are served.

const TURN_EVENTS = ['reasoning.delta', 'text.delta', 'tool.started', 'tool.called', 'tool.progress', 'tool.completed'];

export const executionEvent = (sessionId, outcome, error) => {
  const data = { sessionID: sessionId };
  if (outcome === 'failed') data.error = error;
  // `user` is the one reason this runtime knows: the abort route.
  if (outcome === 'interrupted') data.reason = 'user';
  return { type: `session.execution.${outcome}`, created: Date.now(), data };
};

const engineError = (type, message) => ({ type, message });

const BACKGROUND_SETTLE_MS = 30_000;

const isBusy = (entry) => entry.turns.length > 0 || entry.held !== null;

const ID_CHARACTERS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
let lastIdTime = 0;
let idCounter = 0;

/**
 * A message id in OpenCode's ascending format, the one the UI mints for the
 * prompts it sends (`ascendingId` in packages/ui/src/lib/opencode/ids.ts):
 * `msg_`, 12 hex digits of the time and a counter, 14 random characters. The
 * chat orders messages by creation time and a tie by id, so an answer whose
 * turn began in the millisecond its prompt was stored still sorts after it.
 */
const ascendingMessageId = () => {
  const now = Date.now();
  if (now !== lastIdTime) {
    lastIdTime = now;
    idCounter = 0;
  }
  idCounter += 1;
  const sortable = (BigInt(now) * 0x1000n + BigInt(idCounter)).toString(16).padStart(12, '0').slice(-12);
  const random = [...crypto.randomBytes(14)].map((byte) => ID_CHARACTERS[byte % ID_CHARACTERS.length]).join('');
  return `msg_${sortable}${random}`;
};

export class EngineSessionRuntime {
  constructor({ store, streamHub, controlBridge, accounts = null, toolServer = null, processes = null, backgroundSettleMs = BACKGROUND_SETTLE_MS }) {
    this.store = store;
    this.accounts = accounts;
    this.backgroundSettleMs = backgroundSettleMs;
    this.streamHub = streamHub;
    this.controlBridge = controlBridge;
    this.toolServer = toolServer;
    // Optional agent-scope.js registry: the CLIs a restarted server must not
    // run beside (DOCUMENTATION.md, *Agent processes outlive a restart*).
    this.processes = processes;
    this.live = new Map();
    this.sessionOperations = new Map();
    this.pendingForms = new Map();
    // Outcome of each session's last finished turn. Memory only: after a
    // restart every session reads as idle with no outcome.
    this.outcomes = new Map();
    this.lastOrigins = new Map();
    this.activityListeners = new Set();
    this.turnEndListeners = new Set();
  }

  /**
   * A grant for one process, or null when there is no tool server or it
   * cannot serve now. The session still runs, only without OpenChamber's
   * tools, and the log says why (never the token).
   */
  grantTools(session) {
    // A lean session gets no MCP server; a granted tool server would run without asking.
    if (!this.toolServer || session.lean === true) return null;
    try {
      return this.toolServer.grant({ sessionId: session.id, directory: session.cwd });
    } catch (error) {
      console.warn(`[engine] OpenChamber tools are unavailable for session ${session.id}:`, error instanceof Error ? error.message : String(error));
      return null;
    }
  }

  async toolInstructionsFor(toolGrant) {
    if (!toolGrant) return undefined;
    try {
      return (await this.toolServer.instructions?.()) ?? undefined;
    } catch {
      return undefined;
    }
  }

  describeToolResult(name, output) {
    return this.toolServer?.describeResult(name, output);
  }

  /** Whether the session has a live CLI process, between turns included. */
  isRunning(sessionId) {
    return this.live.has(sessionId);
  }

  /** True while the session has a prompt queued or being answered. A live process alone is not a turn. */
  isTurnActive(sessionId) {
    const entry = this.live.get(sessionId);
    return entry !== undefined && isBusy(entry);
  }

  /** True once the answer has ended and only background work keeps the session running. */
  isWaitingOnBackground(sessionId) {
    const entry = this.live.get(sessionId);
    return entry !== undefined && entry.turns.length === 0 && entry.held !== null;
  }

  /** `succeeded`, `failed` or `interrupted` for the session's last finished turn, or null. */
  lastOutcome(sessionId) {
    return this.outcomes.get(sessionId) ?? null;
  }

  /** Calls `listener(sessionId)` after a turn starts or ends. Returns the unsubscribe function. */
  subscribeActivity(listener) {
    this.activityListeners.add(listener);
    return () => {
      this.activityListeners.delete(listener);
    };
  }

  notifyActivity(sessionId) {
    for (const listener of this.activityListeners) {
      listener(sessionId);
    }
  }

  /** Calls `listener(sessionId, outcome, error)` once per finished turn. Returns the unsubscribe function. */
  subscribeTurnEnd(listener) {
    this.turnEndListeners.add(listener);
    return () => {
      this.turnEndListeners.delete(listener);
    };
  }

  notifyTurnEnd(sessionId, outcome, error) {
    for (const listener of this.turnEndListeners) {
      listener(sessionId, outcome, error);
    }
  }

  /** Drops what the runtime remembers about a deleted session. */
  forget(sessionId) {
    this.outcomes.delete(sessionId);
    this.lastOrigins.delete(sessionId);
  }

  recordOutcome(sessionId, outcome) {
    this.outcomes.set(sessionId, outcome);
    this.notifyActivity(sessionId);
  }

  /**
   * Sessions with a turn still open. A CLI process outlives its turns so the
   * next prompt resumes it, so a live process alone does not mean running.
   */
  runningSessionIds() {
    return [...this.live.values()].filter(isBusy).map((entry) => entry.sessionId);
  }

  hasRunningTurn(engineId) {
    return [...this.live.values()].some((entry) => entry.adapter.id === engineId && isBusy(entry));
  }

  async runSessionOperation(sessionId, operation) {
    const previous = this.sessionOperations.get(sessionId) ?? Promise.resolve();
    const current = previous.catch(() => {}).then(operation);
    this.sessionOperations.set(sessionId, current);
    try { return await current; }
    finally { if (this.sessionOperations.get(sessionId) === current) this.sessionOperations.delete(sessionId); }
  }

  isAccountBusy(engine, accountId) {
    return [...this.live.values()].some((entry) => entry.adapter.id === engine && entry.accountId === accountId && isBusy(entry));
  }

  async retireAccount(engine, accountId) {
    for (const entry of this.live.values()) {
      if (entry.adapter.id !== engine || entry.accountId !== accountId) continue;
      if (isBusy(entry)) throw new AccountError('This account is still answering. Wait for its turns to finish.', 409);
      await this.retire(entry);
    }
  }

  async retireIdleSession(sessionId) {
    const entry = this.live.get(sessionId);
    if (!entry) return;
    if (isBusy(entry)) throw new AccountError('This session is still answering. Retry when it finishes.', 409);
    await this.retire(entry);
  }

  async bindAccount(session, adapter) {
    const account = this.accounts.resolve(adapter.id, adapter.accountId ?? 'default');
    if ((session.accountId ?? 'default') === account.id) return session;
    await this.retireIdleSession(session.id);
    const history = await this.store.getMessages(session.id);
    return this.store.updateSession(session.id, { accountId: account.id, accountLabel: account.label, engineState: null, handoff: history.length > 0 || undefined });
  }

  /**
   * The assistant messages of the session's turns that began and have not
   * ended, in the stored format. A turn's message is stored the moment it
   * ends, so a history read sees each message once: here or in the store.
   */
  openMessages(sessionId) {
    const entry = this.live.get(sessionId);
    if (!entry) return [];
    return entry.turns.flatMap((turn) => turn.snapshot() ?? []);
  }

  broadcast(sessionId, event) {
    this.streamHub.broadcast(sessionId, event);
  }

  /**
   * `messageID` is the id the client minted for the prompt, if any. The user
   * message keeps it, so the client's optimistic copy of the prompt is the
   * stored one, live and after a reload.
   */
  admitSynthetic(sessionId, { id, text, description, metadata }) {
    const item = { id: id ?? ascendingMessageId(), text, description, metadata, createdAt: Date.now() };
    this.broadcast(sessionId, {
      type: 'session.inbox.enqueued',
      created: item.createdAt,
      data: { sessionID: sessionId, inboxID: item.id, item: { type: 'synthetic', payload: { text, description, metadata } } },
    });
    return item;
  }

  /** Where the session's latest prompt came from; null when unknown, also after a server restart. */
  lastOriginOf(sessionId) {
    return this.lastOrigins.get(sessionId) ?? null;
  }

  /**
   * `origin` is where the prompt came from, null when its sender did not say.
   * A turn the server starts by itself passes none and gets no origin note.
   */
  async prompt({ session, adapter, text, attachments = [], context = [], model, effort, permissionMode, messageID, origin }) {
    const sessionId = session.id;
    if (origin !== undefined) this.lastOrigins.set(sessionId, origin);
    const userMessageID = messageID ?? ascendingMessageId();
    const assistantMessageID = ascendingMessageId();

    const createdAt = Date.now();
    const files = attachments.map(({ uri, name, mime }) => ({ uri, name, mime }));
    const userMessage = {
      id: userMessageID,
      role: 'user',
      content: text,
      createdAt,
      parts: [{ id: `${userMessageID}_p0`, type: 'text', text }],
      ...(context.length > 0 ? { context } : {}),
    };
    const payload = { text };
    if (files.length > 0) {
      userMessage.files = files;
      payload.files = toWireFiles(files);
    }
    await this.store.appendMessage(sessionId, userMessage);
    if (text || files.length > 0) {
      this.broadcast(sessionId, {
        type: 'session.inbox.enqueued',
        created: createdAt,
        data: { sessionID: sessionId, inboxID: userMessageID, item: { type: 'user', payload } },
      });
    }
    this.broadcast(sessionId, { type: 'session.execution.started', created: Date.now(), data: { sessionID: sessionId } });

    let entry;
    try {
      entry = await this.ensureProcess({ session, adapter, model, effort, permissionMode });
    } catch (error) {
      // No turn was queued yet, so nothing else would end the execution
      // the UI was just told about. The failure also goes into history: the
      // run's idle record is what a dispatching parent waits for.
      const failure = engineError('EngineStartFailed', error.message || `${adapter.displayName} could not start.`);
      await this.failTurnBeforeStart({ sessionId, adapter, model, assistantMessageID, failure });
      throw error;
    }
    const inboxIDs = context.map((item) => item.id);
    if (text || files.length > 0) inboxIDs.push(userMessageID);
    this.queueTurn(entry, { adapter, model, assistantMessageID, prompt: { messageID: userMessageID, inboxIDs } });

    try {
      // Only the engine gets the note: the stored message is what the user wrote.
      const originNote = origin === undefined || isSlashCommand(text) ? '' : buildOriginNote(origin);
      const promptText = [...context.map((item) => item.text), originNote, text].filter(Boolean).join('\n\n');
      const delivered = await prepareAttachmentsForEngine(attachments);
      entry.process.sendUserMessage(await this.textForProcess(entry, userMessageID, promptText), delivered);
    } catch (error) {
      await this.endSession(entry, 'failed', engineError('EngineSendFailed', error.message || `${adapter.displayName} did not accept the prompt.`));
      throw error;
    }
    // A call that waits for the user (a page asking for an answer) would hold
    // this message behind it until answered; the tool server ends the wait so
    // the agent reads the message instead.
    entry.toolGrant?.noteUserMessage();
    return { assistantMessageID };
  }

  async failTurnBeforeStart({ sessionId, adapter, model, assistantMessageID, failure }) {
    const turn = this.createTurn(sessionId, { adapter, model, assistantMessageID });
    turn.begin();
    this.recordOutcome(sessionId, 'failed');
    const message = turn.finish({ outcome: 'failed', error: failure });
    this.broadcast(sessionId, executionEvent(sessionId, 'failed', failure));
    await this.persist(sessionId, message);
  }

  createTurn(sessionId, { adapter, model, assistantMessageID }) {
    return createTurnTranslator({
      sessionId,
      assistantMessageID,
      agent: adapter.id,
      providerID: adapter.providerID,
      modelID: model,
      broadcast: (event) => this.broadcast(sessionId, event),
      describeToolResult: (name, output) => this.describeToolResult(name, output),
    });
  }

  queueTurn(entry, { adapter, model, assistantMessageID, prompt }) {
    const { sessionId } = entry;
    this.clearHold(entry);
    const turn = { ...this.createTurn(sessionId, { adapter, model, assistantMessageID }), prompt };
    entry.turns.push(turn);
    this.notifyActivity(sessionId);
    if (entry.turns.length === 1) turn.begin();
  }

  /**
   * Begins an assistant message below the `taken` prompts it answers and
   * above the ones still waiting. The transcript is ordered by creation time,
   * and all of them were stamped when they were sent, while an earlier answer
   * was running, so each gets a new time here. Returns the new times by
   * message id, for the store.
   */
  beginBelow(entry, turn, taken) {
    const stamps = new Map();
    const nextStamp = () => {
      entry.lastStamp = Math.max(Date.now(), entry.lastStamp + 1);
      return entry.lastStamp;
    };
    const place = (prompt) => {
      const created = nextStamp();
      stamps.set(prompt.messageID, created);
      for (const inboxID of prompt.inboxIDs) {
        this.broadcast(entry.sessionId, { type: 'session.inbox.delivered', created, data: { sessionID: entry.sessionId, inboxID } });
      }
    };
    taken.forEach(place);
    turn.begin(nextStamp());
    entry.turns.slice(1).forEach(({ prompt }) => place(prompt));
    return stamps;
  }

  handleTurnEvent(entry, eventName, payload) {
    // A call's result belongs to the message that shows the call, so the
    // answer moves below the prompts it took once no call is open.
    if (entry.taken.length > 0 && entry.turns[0]?.hasOpenCall() === false) this.continueBelowTaken(entry);
    const shown = eventName === 'tool.completed' && entry.answerNotes.size > 0 && payload.output
      ? { ...payload, output: [...entry.answerNotes].reduce(withoutOriginNote, payload.output) }
      : payload;
    entry.turns[0]?.handle(eventName, shown);
  }

  /** Continues the running answer in a new message, below the prompts the CLI took into it. */
  continueBelowTaken(entry) {
    const taken = entry.taken.splice(0);
    const [turn] = entry.turns;
    if (turn.isEmpty()) {
      void this.restampPrompts(entry.sessionId, this.beginBelow(entry, turn, taken));
      return;
    }
    const answered = turn.finish({ outcome: 'continued' });
    const { adapter, model } = entry;
    entry.turns[0] = { ...this.createTurn(entry.sessionId, { adapter, model, assistantMessageID: ascendingMessageId() }), prompt: turn.prompt };
    const stamps = this.beginBelow(entry, entry.turns[0], taken);
    void this.persist(entry.sessionId, answered);
    void this.restampPrompts(entry.sessionId, stamps);
  }

  openUnpromptedTurn(entry) {
    if (entry.ended || entry.turns.length > 0) return;
    this.broadcast(entry.sessionId, { type: 'session.execution.started', created: Date.now(), data: { sessionID: entry.sessionId } });
    this.queueTurn(entry, { adapter: entry.adapter, model: entry.model, assistantMessageID: ascendingMessageId() });
  }

  async ensureProcess({ session, adapter, model, effort, permissionMode }) {
    const accountId = session.accountId ?? 'default';
    if (accountId !== 'default' && !this.accounts) throw new Error('Engine account resolver is unavailable');
    const guarded = session.guarded === true;
    const env = accountId === 'default' ? undefined : this.accounts.environment(adapter.id, accountId);
    const existing = this.live.get(session.id);
    if (existing && existing.process.isAlive) {
      // A CLI reads its model, effort and permission mode when it starts. A
      // live process between turns that runs on other settings than this
      // prompt asks for is replaced by one that resumes the conversation; one
      // still answering a turn keeps them until the queue drains.
      const sameSettings = existing.adapter === adapter
        && existing.model === model
        && existing.effort === effort
        && existing.permissionMode === permissionMode
        && existing.guarded === guarded;
      if (sameSettings || isBusy(existing)) return existing;
      await this.retire(existing);
    }

    await this.processes?.stopLeftover(session.id);
    const toolGrant = this.grantTools(session);
    const toolInstructions = await this.toolInstructionsFor(toolGrant);
    const handoff = Boolean(session.handoff);
    const resume = !handoff && await this.hasAnsweredTurn(session.id);
    let process;
    try {
      process = adapter.createProcess({
        sessionId: session.id,
        accountId,
        env,
        cwd: session.cwd,
        model,
        effort,
        permissionMode,
        resume,
        engineState: session.engineState ?? null,
        handoff,
        toolServer: toolGrant?.server,
        toolInstructions,
        lean: session.lean === true,
        noTools: session.noTools === true,
        guarded,
      });
    } catch (error) {
      toolGrant?.revoke();
      throw error;
    }
    const entry = { sessionId: session.id, directory: session.cwd, adapter, accountId, process, model, effort, permissionMode, guarded, toolGrant, handoff, turns: [], taken: [], answerNotes: new Set(), lastStamp: 0, ended: false, backgroundTasks: [], held: null, settleTimer: null };
    this.live.set(session.id, entry);

    for (const eventName of TURN_EVENTS) {
      process.on(eventName, (payload) => this.handleTurnEvent(entry, eventName, payload));
    }
    // The CLI answers the next queued prompt inside the running turn, so that
    // prompt gets no turn of its own: one waiting for a result that never
    // comes would keep the session busy and shift every later answer.
    process.on('prompt.merged', () => {
      entry.taken.push(...entry.turns.splice(1, 1).map(({ prompt }) => prompt));
    });
    process.on('turn.started', () => {
      this.openUnpromptedTurn(entry);
    });
    process.on('background.changed', ({ tasks }) => {
      this.updateBackground(entry, tasks);
    });
    process.on('engine.state', (engineState) => {
      if (entry.ended || this.live.get(session.id) !== entry) return;
      void this.saveEngineState(session.id, engineState);
    });
    process.on('permission.requested', (request) => {
      void this.handlePermission(entry, request);
    });
    process.on('question.requested', (request) => {
      void this.handleQuestion(entry, request);
    });
    process.on('form.requested', (form) => {
      if (entry.ended) return;
      this.pendingForms.set(form.id, { entry, form: { ...form, sessionID: entry.sessionId }, replying: false });
      this.broadcast(entry.sessionId, { type: 'form.created', created: Date.now(), data: { form: { ...form, sessionID: entry.sessionId } } });
      this.notifyActivity(entry.sessionId);
    });
    process.on('form.settled', ({ id, cancelled, answer }) => this.settleForm(entry.sessionId, id, cancelled, answer));
    process.on('catalog.updated', ({ kind }) => {
      this.broadcast(entry.sessionId, { type: `${kind}.updated`, created: Date.now(), location: { directory: entry.directory }, data: {} });
    });
    process.on('turn.interrupted', () => { void this.retire(entry); });
    process.on('turn.completed', (result) => {
      void this.completeTurn(entry, result);
    });
    process.on('error', (error) => {
      void this.endSession(entry, 'failed', engineError('EngineProcessError', error?.message || `${adapter.displayName} failed.`));
    });
    process.on('exit', () => {
      void this.endSession(entry, 'failed', engineError('EngineExited', `${adapter.displayName} stopped before the turn finished.`));
    });

    try {
      await process.start();
    } catch (error) {
      await this.endSession(entry, 'failed', engineError('EngineStartFailed', error.message || `${adapter.displayName} could not start.`));
      throw error;
    }
    entry.pid = process.pid;
    void this.processes?.record(session.id, entry.pid);
    return entry;
  }

  async handlePermission(entry, request) {
    // A guarded call waits for the owner in every mode, also after "allow the rest of the chat".
    if (!request.guard && (
      entry.permissionMode === 'bypass'
      || entry.permissionMode === 'bypassPermissions'
      || this.controlBridge.isSessionAllowed(entry.sessionId)
    )) {
      entry.process.respondPermission(request.requestId, 'allow');
      return;
    }
    if (entry.permissionMode === 'dontAsk') {
      entry.process.respondPermission(request.requestId, 'deny');
      return;
    }
    this.broadcast(entry.sessionId, {
      type: 'permission.asked',
      created: Date.now(),
      data: toPermissionRequest(entry.sessionId, request),
    });
    const decision = await this.controlBridge.handleControlRequest(entry.sessionId, request, entry.permissionMode);
    this.broadcast(entry.sessionId, {
      type: 'permission.replied',
      created: Date.now(),
      data: { sessionID: entry.sessionId, requestID: request.requestId },
    });
    if (entry.ended || !entry.process.isAlive) return;
    const unanswered = decision.reason === 'timeout' ? 'Nobody answered the approval request in time, so this was not done.' : undefined;
    entry.process.respondPermission(request.requestId, decision.behavior, unanswered);
  }

  async handleQuestion(entry, request) {
    const { sessionId } = entry;
    const form = toQuestionForm(sessionId, request);
    this.broadcast(sessionId, { type: 'form.created', created: Date.now(), data: { form } });
    const { answer, origin } = await this.controlBridge.askQuestion(sessionId, form) ?? {};
    this.broadcast(sessionId, answer
      ? { type: 'form.replied', created: Date.now(), data: { id: form.id, sessionID: sessionId, answer } }
      : { type: 'form.cancelled', created: Date.now(), data: { id: form.id, sessionID: sessionId } });
    if (entry.ended || !entry.process.isAlive) return;
    if (!answer) {
      entry.process.respondQuestion(request.requestId, null);
      return;
    }
    const answers = toQuestionAnswers(answer);
    if (!origin) {
      entry.process.respondQuestion(request.requestId, answers);
      return;
    }
    this.lastOrigins.set(sessionId, origin);
    const note = buildOriginNote(origin);
    entry.answerNotes.add(note);
    entry.process.respondQuestion(request.requestId, withOriginNote(answers, note));
  }

  getPendingForms(sessionId, directory) {
    return [...this.pendingForms.values()].filter((pending) => (!sessionId || pending.entry.sessionId === sessionId) && (!directory || pending.entry.directory === directory)).map((pending) => pending.form);
  }

  settleForm(sessionId, id, cancelled = false, answer = {}) {
    const pending = this.pendingForms.get(id);
    if (!pending || pending.entry.sessionId !== sessionId) return;
    this.pendingForms.delete(id);
    this.broadcast(sessionId, { type: cancelled ? 'form.cancelled' : 'form.replied', created: Date.now(), data: { id, sessionID: sessionId, ...(!cancelled ? { answer } : {}) } });
    this.notifyActivity(sessionId);
  }

  async respondForm(sessionId, id, answer) {
    const pending = this.pendingForms.get(id);
    if (!pending || pending.entry.sessionId !== sessionId || pending.replying || pending.entry.ended) throw new Error('Pending form not found.');
    pending.replying = true;
    try {
      await pending.entry.process.respondForm(id, answer);
      this.settleForm(sessionId, id, answer === null, answer);
    } catch (error) {
      pending.replying = false;
      throw error;
    }
  }

  async completeTurn(entry, { outcome, usage, error }) {
    const turn = entry.turns.shift();
    if (!turn) return;
    entry.taken = [];
    this.recordOutcome(entry.sessionId, outcome);
    const message = turn.finish({ outcome, usage, error });
    const next = entry.turns[0];
    let stamps = new Map();
    const result = { outcome, error: error ?? engineError('EngineTurnFailed', `${entry.adapter.displayName} ended the turn with an error.`) };
    if (next) {
      stamps = this.beginBelow(entry, next, [next.prompt]);
    } else if (entry.backgroundTasks.length > 0) {
      this.holdExecution(entry, result);
    } else {
      this.finishExecution(entry, result);
    }
    await Promise.all([this.persist(entry.sessionId, message), this.restampPrompts(entry.sessionId, stamps)]);
  }

  finishExecution(entry, { outcome, error }) {
    this.controlBridge.clearSession(entry.sessionId);
    this.broadcast(entry.sessionId, executionEvent(entry.sessionId, outcome, error));
    this.notifyTurnEnd(entry.sessionId, outcome, error);
  }

  holdExecution(entry, result) {
    entry.held = result;
    this.broadcast(entry.sessionId, {
      type: 'session.background.waiting',
      created: Date.now(),
      data: { sessionID: entry.sessionId, tasks: entry.backgroundTasks },
    });
    this.notifyActivity(entry.sessionId);
  }

  clearHold(entry) {
    clearTimeout(entry.settleTimer);
    entry.settleTimer = null;
    entry.held = null;
  }

  updateBackground(entry, tasks) {
    entry.backgroundTasks = tasks;
    clearTimeout(entry.settleTimer);
    entry.settleTimer = null;
    if (!entry.held || tasks.length > 0) return;
    entry.settleTimer = setTimeout(() => this.releaseExecution(entry), this.backgroundSettleMs);
    entry.settleTimer.unref?.();
  }

  releaseExecution(entry) {
    const { held } = entry;
    if (!held || entry.ended) return;
    this.clearHold(entry);
    this.finishExecution(entry, held);
    this.notifyActivity(entry.sessionId);
  }

  /**
   * Ends every queued turn with one outcome and forgets the process. Safe to
   * call twice. `error` describes a failure; other outcomes ignore it.
   */
  async endSession(entry, outcome, error = engineError('EngineFailed', `${entry.adapter.displayName} failed.`)) {
    if (entry.ended) return;
    entry.ended = true;
    const held = entry.held !== null;
    this.clearHold(entry);
    if (this.live.get(entry.sessionId) === entry) this.live.delete(entry.sessionId);
    if (entry.pid) void this.processes?.forget(entry.sessionId, entry.pid);
    // The token dies with the process, and calls it still runs are aborted.
    entry.toolGrant?.revoke();
    this.controlBridge.clearSession(entry.sessionId);
    for (const form of this.getPendingForms(entry.sessionId)) this.settleForm(entry.sessionId, form.id, true);

    const pending = entry.turns.splice(0);
    const announce = pending.length > 0 || held;
    if (announce) this.recordOutcome(entry.sessionId, outcome);
    for (const turn of pending) {
      await this.persist(entry.sessionId, turn.finish({ outcome, error }));
    }
    if (announce) {
      this.broadcast(entry.sessionId, executionEvent(entry.sessionId, outcome, error));
      this.notifyTurnEnd(entry.sessionId, outcome, error);
    }
  }

  async textForProcess(entry, userMessageID, text) {
    if (!entry.handoff) return text;
    entry.handoff = false;
    const history = await this.store.getMessages(entry.sessionId);
    return buildHandoffPrompt(history.filter((message) => message.id !== userMessageID), text);
  }

  /** Whether an earlier turn of the session got an answer, so the CLI has a conversation to continue. */
  async hasAnsweredTurn(sessionId) {
    const messages = await this.store.getMessages(sessionId);
    return messages.some((message) => message.role === 'assistant');
  }

  /** Keeps what the CLI needs to resume this session in a later process, such as its own conversation id. */
  async saveEngineState(sessionId, engineState) {
    try {
      await this.store.updateSession(sessionId, { engineState, handoff: undefined });
    } catch (error) {
      console.error('[engine] Failed to store engine state:', error.message);
    }
  }

  async persist(sessionId, message) {
    if (!message) return;
    try {
      await this.store.appendMessage(sessionId, message);
    } catch (error) {
      console.error('[engine] Failed to persist assistant message:', error.message);
    }
  }

  async restampPrompts(sessionId, stamps) {
    if (stamps.size === 0) return;
    try {
      await this.store.restampPrompts(sessionId, stamps);
    } catch (error) {
      console.error('[engine] Failed to store the order of queued prompts:', error.message);
    }
  }

  /**
   * Hands a new permission mode to the session's live CLI. Resolves `now`
   * when the running process took it (or already runs on it), and
   * `next-message` when it reaches the CLI with the next prompt instead: no
   * process is running, the engine cannot switch a running process to this
   * mode, or the CLI refused. `ensureProcess` then replaces the idle process,
   * because its mode differs from the session's.
   */
  async applyPermissionMode(sessionId, mode) {
    const entry = this.live.get(sessionId);
    if (!entry || !entry.process.isAlive) return 'next-message';
    if (entry.permissionMode === mode) return 'now';
    const live = entry.adapter.livePermissionModes ?? [];
    if (!live.includes(mode) || !(entry.process.setPermissionMode instanceof Function)) return 'next-message';
    try {
      await entry.process.setPermissionMode(mode);
    } catch (error) {
      console.warn(`[engine] ${entry.adapter.displayName} kept its permission mode for session ${sessionId} until its next prompt:`, error instanceof Error ? error.message : String(error));
      return 'next-message';
    }
    if (entry.ended) return 'next-message';
    entry.permissionMode = mode;
    return 'now';
  }

  /** Stops the session's CLI. Queued turns end as interrupted. */
  async abort(sessionId) {
    const entry = this.live.get(sessionId);
    if (!entry) return false;
    const ending = this.endSession(entry, 'interrupted');
    await entry.process.abort();
    await ending;
    return true;
  }

  /** Stops an idle process quietly: it has no turn, so nothing is announced. */
  async shutdown() {
    await Promise.all([...this.live.keys()].map((id) => this.abort(id)));
  }

  async retire(entry) {
    const ending = this.endSession(entry, 'interrupted');
    await entry.process.abort();
    await ending;
  }
}
