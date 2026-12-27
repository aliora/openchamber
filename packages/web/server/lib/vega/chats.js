import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { eraseFrom, LOG_FILE, PAGE_FILE, foldHistory, maskField, parseLine } from './conversation-log.js';
import { buildHistoryContext } from './history-context.js';
import { cardTitle } from './work-cards.js';

export const RESET_TEXT = 'Bağlam sıfırlandı';
export const NEW_CHAT_NAME = 'Yeni sohbet';
const PREVIOUS_ID = 'previous';
const PREVIOUS_NAME = 'Önceki konuşma';
const CHAT_FILE = /^(previous|[0-9a-f-]{36})\.jsonl$/;
const CHAT_EVENTS = new Set(['line', 'withdrawn', 'summary', 'work', 'phone', 'question']);
const MAX_NAME_CHARS = 40;
const MAX_LAST_LINE_CHARS = 120;
const MAX_OLD_BRAINS = 20;
// One file holds a chat of months, step updates of its work cards included.
const TAIL_BYTES = 8 * 1024 * 1024;

const clip = (text, max) => {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max - 1);
  const word = cut.lastIndexOf(' ');
  return `${(word > max / 2 ? cut.slice(0, word) : cut).trimEnd()}…`;
};

const namesIn = (dir, pattern) => {
  try {
    return fs.readdirSync(dir).filter((name) => pattern.test(name)).sort();
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
};

const replaceFile = (file, text) => {
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, text, { mode: 0o600 });
  fs.renameSync(temp, file);
};

const sameSession = (a, b) => a?.hostId === b?.hostId && a?.sessionId === b?.sessionId;

const newChat = (id, at) => ({
  id,
  name: NEW_CHAT_NAME,
  named: false,
  nameLine: null,
  lastLine: '',
  lastLineId: null,
  empty: true,
  archived: false,
  createdAt: at,
  usedAt: at,
  brain: null,
  oldBrains: [],
});

const lastLineOf = (line) => clip(line.text || line.page?.title || line.media?.name, MAX_LAST_LINE_CHARS);

const takeLine = (chat, line) => {
  if (chat.empty && line.role === 'user') {
    chat.empty = false;
    if (!chat.named) {
      chat.name = clip(cardTitle(line.text || lastLineOf(line)), MAX_NAME_CHARS) || NEW_CHAT_NAME;
      chat.nameLine = line.id;
    }
  }
  if (line.mark !== 'reset') {
    chat.lastLine = lastLineOf(line);
    chat.lastLineId = line.id;
  }
};

/**
 * Vega's chats: `<dir>/<id>.jsonl` holds what one chat shows, `<dir>/index.json` their names, the active one and each
 * one's brain session, and `<dir>/pages` the pages drawn in them. Nothing here is pruned. The returned `log` has the
 * interface of the conversation log: every event still goes to the day file, and what a chat shows also to its own.
 * On the first open the day files become the chat "Önceki konuşma"; they stay where they are.
 */
export function createChats({ dir, log: dayLog, legacyDir, now = Date.now, logger = console }) {
  const indexFile = path.join(dir, 'index.json');
  const pagesDir = path.join(dir, 'pages');
  const fileOf = (id) => path.join(dir, `${id}.jsonl`);
  // The chat that work going on in the background belongs to; without one it is the chat on the screen.
  const scope = new AsyncLocalStorage();
  let index;

  const saveIndex = () => {
    try {
      replaceFile(indexFile, `${JSON.stringify(index, null, 2)}\n`);
    } catch (error) {
      logger.warn('[vega] chat index write failed:', error.message);
    }
  };

  const find = (id) => index.chats.find((chat) => chat.id === id) ?? null;
  const active = () => find(index.activeId);
  const here = () => find(scope.getStore())?.id ?? index.activeId;

  /** Name, last line and emptiness as the chat's own file has them; the rest of `chat` is kept. */
  const describe = (chat) => {
    const events = fs.existsSync(fileOf(chat.id)) ? fs.readFileSync(fileOf(chat.id), 'utf8').split('\n').map(parseLine).filter(Boolean) : [];
    const withdrawn = new Set(events.filter(({ type }) => type === 'withdrawn').map(({ id }) => id));
    const given = events.findLast(({ type }) => type === 'named')?.name;
    const next = { ...chat, empty: true, lastLine: '', lastLineId: null, nameLine: null };
    if (given) Object.assign(next, { name: given, named: true });
    if (!next.named) next.name = NEW_CHAT_NAME;
    const lines = events.filter((event) => event.type === 'line' && !withdrawn.has(event.id));
    for (const line of lines) takeLine(next, line);
    return { next, firstAt: Date.parse(events[0]?.at), lastAt: Date.parse(lines.at(-1)?.at) };
  };

  const fromFile = (id) => {
    const at = now();
    const { next, firstAt, lastAt } = describe({ ...newChat(id, at), ...(id === PREVIOUS_ID && { name: PREVIOUS_NAME, named: true }) });
    return { ...next, createdAt: firstAt || at, usedAt: lastAt || firstAt || at };
  };

  const migrate = () => {
    const events = namesIn(legacyDir, LOG_FILE).flatMap((name) =>
      fs.readFileSync(path.join(legacyDir, name), 'utf8').split('\n').filter((raw) => CHAT_EVENTS.has(parseLine(raw)?.type)));
    if (events.length === 0) return;
    const legacyPages = path.join(legacyDir, 'pages');
    for (const name of namesIn(legacyPages, PAGE_FILE)) fs.copyFileSync(path.join(legacyPages, name), path.join(pagesDir, name));
    replaceFile(fileOf(PREVIOUS_ID), `${events.join('\n')}\n`);
  };

  const readIndex = () => {
    let text;
    try {
      text = fs.readFileSync(indexFile, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
    const saved = parseLine(text);
    if (Array.isArray(saved?.chats) && saved.chats.every((chat) => CHAT_FILE.test(`${chat?.id}.jsonl`))) return saved;
    logger.warn('[vega] chat index is unreadable, rebuilt from the chat files');
    fs.renameSync(indexFile, `${indexFile}.broken-${now()}`);
    return null;
  };

  const latestOpen = () => index.chats.filter((chat) => !chat.archived).sort((a, b) => b.usedAt - a.usedAt)[0];

  const add = () => {
    const chat = newChat(crypto.randomUUID(), now());
    index.chats.push(chat);
    return chat;
  };

  const load = () => {
    fs.mkdirSync(pagesDir, { recursive: true, mode: 0o700 });
    const saved = readIndex();
    if (!saved && namesIn(dir, CHAT_FILE).length === 0) migrate();
    index = { activeId: saved?.activeId ?? null, chats: (saved?.chats ?? []).map((chat) => ({ ...newChat(chat.id, now()), ...chat })) };
    for (const name of namesIn(dir, CHAT_FILE)) {
      const id = name.replace(/\.jsonl$/, '');
      if (!find(id)) index.chats.push(fromFile(id));
    }
    if (!active() || active().archived) index.activeId = (latestOpen() ?? add()).id;
    saveIndex();
  };
  load();

  const append = (id, type, fields) => {
    const at = now();
    fs.appendFileSync(fileOf(id), `${JSON.stringify({ at: new Date(at).toISOString(), type, ...fields }, maskField)}\n`, { mode: 0o600 });
    return at;
  };

  const writeToChat = (id, type, fields) => {
    const chat = find(id);
    if (!chat) return;
    try {
      const at = append(id, type, fields);
      if (type === 'line') {
        takeLine(chat, JSON.parse(JSON.stringify(fields, maskField)));
        chat.usedAt = at;
      } else if (type === 'withdrawn' && [chat.nameLine, chat.lastLineId].includes(fields.id)) {
        Object.assign(chat, describe(chat).next);
      } else return;
      saveIndex();
    } catch (error) {
      logger.warn('[vega] chat write failed:', error.message);
    }
  };

  const readHistory = ({ chatId = index.activeId, maxLines } = {}) =>
    foldHistory(fs.existsSync(fileOf(chatId)) ? [fileOf(chatId)] : [], { maxLines, tailBytes: TAIL_BYTES });

  const log = {
    write(type, { chatId = here(), ...fields } = {}) {
      const kept = CHAT_EVENTS.has(type);
      dayLog.write(type, kept ? { ...fields, chatId } : fields);
      if (kept) writeToChat(chatId, type, fields);
    },
    start: () => dayLog.start(),
    end: () => dayLog.end(),
    readHistory,
    writePage(html) {
      try {
        const id = crypto.randomUUID();
        fs.writeFileSync(path.join(pagesDir, `${id}.html`), html, { mode: 0o600 });
        return id;
      } catch (error) {
        logger.warn('[vega] page write failed:', error.message);
        return null;
      }
    },
    readPage(id) {
      if (!PAGE_FILE.test(`${id}.html`)) return null;
      try {
        return fs.readFileSync(path.join(pagesDir, `${id}.html`), 'utf8');
      } catch (error) {
        if (error.code !== 'ENOENT') logger.warn('[vega] page read failed:', error.message);
        return dayLog.readPage(id);
      }
    },
    erase(ids) {
      dayLog.erase(ids);
      const gone = new Set(ids);
      for (const chat of index.chats) {
        if (fs.existsSync(fileOf(chat.id)) && eraseFrom(fileOf(chat.id), gone)) Object.assign(chat, describe(chat).next);
      }
      saveIndex();
    },
    clear() {
      dayLog.clear();
      for (const name of namesIn(pagesDir, PAGE_FILE)) fs.rmSync(path.join(pagesDir, name), { force: true });
      for (const name of namesIn(dir, CHAT_FILE)) fs.rmSync(path.join(dir, name), { force: true });
      index = { activeId: null, chats: [] };
      index.activeId = add().id;
      saveIndex();
    },
    get conversationId() {
      return dayLog.conversationId;
    },
  };

  const retireBrain = (chat) => {
    if (chat.brain) chat.oldBrains = [...chat.oldBrains, chat.brain].slice(-MAX_OLD_BRAINS);
    chat.brain = null;
  };

  const isFresh = (chat) => chat.empty && !chat.named && !chat.archived;

  return {
    log,
    get activeId() {
      return index.activeId;
    },
    /** The chat `run` put this work in, else the active one. */
    get here() {
      return here();
    },
    /** Everything `work` does and starts, also later, belongs to that chat, whichever is on the screen by then. */
    run: (id, work) => scope.run(find(id) ? id : index.activeId, work),
    /** For what outlives the work that started it: the call, its timers. */
    outside: (work) => scope.exit(work),
    get: find,
    /** The most recently used first. */
    list: () => [...index.chats].sort((a, b) => b.usedAt - a.usedAt),
    /** Whether nothing was said in it, so that a new chat would be the same. */
    isFresh: (id) => isFresh(find(id)),
    /** The empty chat when there is one, so that two of them never stand in the list. */
    create() {
      const chat = index.chats.find(isFresh) ?? add();
      chat.usedAt = now();
      index.activeId = chat.id;
      saveIndex();
      return chat;
    },
    open(id) {
      const chat = find(id);
      if (!chat) return null;
      chat.archived = false;
      index.activeId = id;
      saveIndex();
      return chat;
    },
    /** The text stays; the brain starts over and gets nothing from above the line this draws. */
    reset() {
      const chat = active();
      retireBrain(chat);
      if (readHistory({ maxLines: 1 }).lines.some((line) => line.mark !== 'reset')) {
        log.write('line', { chatId: chat.id, id: crypto.randomUUID(), role: 'narrator', text: RESET_TEXT, mark: 'reset' });
      }
      saveIndex();
    },
    rename(id, name) {
      const chat = find(id);
      const given = clip(name, MAX_NAME_CHARS);
      if (!chat || !given) return false;
      append(id, 'named', { name: given });
      Object.assign(chat, { name: given, named: true });
      saveIndex();
      return true;
    },
    archive(id, archived) {
      const chat = find(id);
      if (!chat) return false;
      chat.archived = archived;
      if (archived && index.activeId === id) index.activeId = (latestOpen() ?? add()).id;
      saveIndex();
      return true;
    },
    setBrain(id, session) {
      const chat = find(id);
      if (!chat || sameSession(chat.brain, session)) return;
      retireBrain(chat);
      chat.brain = session;
      saveIndex();
    },
    /** Which chat a brain session belongs to; `current` is false for one a reset left behind. */
    chatOf(hostId, sessionId) {
      const session = { hostId, sessionId };
      for (const chat of index.chats) {
        if (sameSession(chat.brain, session)) return { chatId: chat.id, current: true };
        if (chat.oldBrains.some((old) => sameSession(old, session))) return { chatId: chat.id, current: false };
      }
      return null;
    },
    /** What a new brain session is told about this chat: nothing of another one, nothing above its last reset. */
    context(id = index.activeId) {
      const { lines, summary, resetAt } = readHistory({ chatId: id });
      const from = lines.findLastIndex((line) => line.mark === 'reset') + 1;
      return buildHistoryContext({ lines: lines.slice(from), summary: summary && (!resetAt || summary.at > resetAt) ? summary : null });
    },
  };
}
