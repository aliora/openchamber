import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { resolveEngineDataDir } from './data-dir.js';

// Stored paths use forward slashes so a Windows cwd matches its UI directory key.
const normalizeFsPath = (rawPath) => rawPath.replace(/\\/g, '/');

const toStoredMessage = (message) => {
  const msg = {
    id: message.id || crypto.randomUUID(),
    role: message.role || 'user',
    content: message.content || '',
    createdAt: message.createdAt || Date.now(),
    parts: message.parts || [],
  };
  if (message.agent) msg.agent = message.agent;
  if (message.model) msg.model = message.model;
  // An assistant message also keeps how its turn ended (wire-messages.js).
  if (message.completedAt) msg.completedAt = message.completedAt;
  if (message.outcome) msg.outcome = message.outcome;
  if (message.tokens) msg.tokens = message.tokens;
  if (message.context) msg.context = message.context;
  if (message.files) msg.files = message.files;
  if (message.error) msg.error = message.error;
  return msg;
};

// Several OpenChamber servers on one machine (the desktop app and `openchamber
// serve`, say) share this file. Each one re-reads it before every read and
// write when it changed on disk, so one server's save does not drop the
// sessions another one added. The writes are synchronous, so the window in
// which two servers could still interleave is a stat, a parse and a rename.
export class LocalSessionStore {
  constructor(options = {}) {
    this.storagePath = options.storagePath || path.join(resolveEngineDataDir(), 'sessions.json');
    this.data = null;
    this.loadedStamp = null;
    this.refresh();
  }

  // Every save renames a new file into place, so the inode changes even when
  // two saves land in the same millisecond with the same size.
  stampOf(stat) {
    return `${stat.ino}:${stat.mtimeMs}:${stat.size}`;
  }

  /** Loads the file when this process has not seen its current version. */
  refresh() {
    let stat;
    try {
      stat = fs.statSync(this.storagePath);
    } catch {
      // No file yet: start empty and create it, so the next server reads the same thing.
      if (!this.data) {
        this.data = { sessions: {}, messages: {} };
        this.saveSync();
      }
      return;
    }
    if (this.data && this.loadedStamp === this.stampOf(stat)) return;

    try {
      this.data = JSON.parse(fs.readFileSync(this.storagePath, 'utf8'));
      this.loadedStamp = this.stampOf(stat);
    } catch (err) {
      // An unreadable file is moved aside, never overwritten: an empty store
      // saved over it would erase every session it holds.
      const aside = `${this.storagePath}.unreadable-${Date.now()}`;
      try {
        fs.renameSync(this.storagePath, aside);
        console.error(`[engine] Session store could not be read and was moved to ${aside}:`, err.message);
      } catch (renameErr) {
        console.error('[engine] Session store could not be read or moved aside:', renameErr.message);
      }
      if (!this.data) this.data = { sessions: {}, messages: {} };
      this.loadedStamp = null;
    }
  }

  saveSync() {
    if (!this.data) return;
    try {
      fs.mkdirSync(path.dirname(this.storagePath), { recursive: true });
      // The pid keeps two servers that save in the same millisecond off each other's temp file.
      const tmp = `${this.storagePath}.tmp.${process.pid}.${Date.now()}`;
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
      fs.renameSync(tmp, this.storagePath);
      this.loadedStamp = this.stampOf(fs.statSync(this.storagePath));
    } catch (err) {
      console.error('Failed to save session store:', err);
    }
  }

  async listSessions(options = {}) {
    this.refresh();
    const targetCwd = options.cwd ? normalizeFsPath(options.cwd).toLowerCase() : null;

    const list = Object.values(this.data.sessions || {});
    const filtered = targetCwd
      ? list.filter((s) => s.cwd && normalizeFsPath(s.cwd).toLowerCase() === targetCwd)
      : list;

    return filtered.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  async getSession(id) {
    this.refresh();
    return this.data.sessions?.[id] || null;
  }

  async createSession(data = {}) {
    this.refresh();
    const id = data.id || crypto.randomUUID();
    const now = Date.now();

    const session = {
      id,
      engine: data.engine,
      accountId: data.accountId ?? 'default',
      accountLabel: data.accountLabel ?? 'Default',
      cwd: data.cwd ? normalizeFsPath(data.cwd) : normalizeFsPath(process.cwd()),
      model: data.model || 'sonnet',
      effort: data.effort || 'medium',
      permissionMode: data.permissionMode || 'auto',
      createdAt: now,
      updatedAt: now,
    };
    // A session created without a title has none, and each client shows its
    // own word for an untitled session in the user's language.
    if (data.title) session.title = data.title;
    if (typeof data.parentID === 'string' && data.parentID) session.parentID = data.parentID;
    if (data.guarded === true) session.guarded = true;

    if (!this.data.sessions) this.data.sessions = {};
    if (!this.data.messages) this.data.messages = {};

    this.data.sessions[id] = session;
    this.data.messages[id] = [];
    this.saveSync();

    return session;
  }

  async updateSession(id, patch = {}) {
    this.refresh();
    const session = this.data.sessions?.[id];
    if (!session) {
      throw new Error(`Session not found: ${id}`);
    }

    Object.assign(session, patch, { updatedAt: Date.now() });
    if (patch.cwd) {
      session.cwd = normalizeFsPath(patch.cwd);
    }

    this.saveSync();
    return session;
  }

  async deleteSession(id) {
    this.refresh();
    if (!this.data.sessions?.[id]) return false;

    delete this.data.sessions[id];
    delete this.data.messages?.[id];
    this.saveSync();
    return true;
  }

  async getMessages(sessionId) {
    this.refresh();
    return this.data.messages?.[sessionId] || [];
  }

  /** Copies the first `count` stored messages of one session to another, in one write. */
  async copyMessages(fromSessionId, toSessionId, count) {
    this.refresh();
    const source = this.data.messages?.[fromSessionId] ?? [];
    this.data.messages[toSessionId] = structuredClone(source.slice(0, count));
    this.saveSync();
  }

  async appendMessage(sessionId, message) {
    const [msg] = await this.appendMessages(sessionId, [message]);
    return msg;
  }

  /** Stores several messages with one write, as a transfer imports a whole history. */
  async appendMessages(sessionId, messages) {
    this.refresh();
    if (!this.data.messages[sessionId]) {
      this.data.messages[sessionId] = [];
    }

    const stored = messages.map(toStoredMessage);
    this.data.messages[sessionId].push(...stored);

    if (this.data.sessions?.[sessionId]) {
      this.data.sessions[sessionId].updatedAt = Date.now();
    }

    this.saveSync();
    return stored;
  }

  /**
   * Gives stored prompts a new creation time, their context included, and
   * moves them behind the messages stored so far. `stamps` maps a message id
   * to its time, in transcript order.
   */
  async restampPrompts(sessionId, stamps) {
    this.refresh();
    const messages = this.data.messages?.[sessionId] ?? [];
    const byId = new Map(messages.map((message) => [message.id, message]));
    const moved = [...stamps].flatMap(([id, createdAt]) => {
      const message = byId.get(id);
      if (!message) return [];
      if (!message.context) return [{ ...message, createdAt }];
      return [{ ...message, createdAt, context: message.context.map((item) => ({ ...item, createdAt })) }];
    });
    if (moved.length === 0) return;

    this.data.messages[sessionId] = [...messages.filter((message) => !stamps.has(message.id)), ...moved];
    this.saveSync();
  }

  async appendPart(sessionId, messageId, part) {
    this.refresh();
    const messages = this.data.messages?.[sessionId];
    if (!messages) return;

    const msg = messages.find((m) => m.id === messageId);
    if (!msg) return;

    if (!msg.parts) msg.parts = [];
    msg.parts.push(part);

    this.saveSync();
  }

  async updatePart(sessionId, messageId, partIndex, patch) {
    this.refresh();
    const messages = this.data.messages?.[sessionId];
    if (!messages) return;

    const msg = messages.find((m) => m.id === messageId);
    if (!msg || !msg.parts || !msg.parts[partIndex]) return;

    Object.assign(msg.parts[partIndex], patch);
    this.saveSync();
  }
}
