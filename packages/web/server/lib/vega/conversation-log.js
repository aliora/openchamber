import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { MASK, SECRET_NAME, maskSecrets } from './secret-mask.js';

export { maskSecrets };

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_AGE_DAYS = 14;
const MAX_TOTAL_BYTES = 50 * 1024 * 1024;
const PRUNE_EVERY_WRITES = 500;
export const LOG_FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;
export const PAGE_FILE = /^[0-9a-f-]{36}\.html$/;
const HISTORY_LINES = 200;
const HISTORY_WORK = 40;
// A day file read for history is cut to its tail: history needs the newest lines, not a 50 MB parse per client.
const HISTORY_TAIL_BYTES = 2 * 1024 * 1024;
const SECRET_KEY = new RegExp(`^\\w*${SECRET_NAME}$|^(?:proxy-)?authorization$`, 'i');

/** Visits every value of a logged event, nested tool arguments included; a field named like a secret is hidden whole. */
export const maskField = (key, value) => {
  if (SECRET_KEY.test(key)) return MASK;
  return value === String(value) ? maskSecrets(value) : value;
};

const readTail = (file, tailBytes) => {
  const size = fs.statSync(file).size;
  if (size <= tailBytes) return fs.readFileSync(file, 'utf8');
  const handle = fs.openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(tailBytes);
    fs.readSync(handle, buffer, 0, tailBytes, size - tailBytes);
    const text = buffer.toString('utf8');
    return text.slice(text.indexOf('\n') + 1);
  } finally {
    fs.closeSync(handle);
  }
};

export const parseLine = (line) => {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
};

/** Rewrites an event file without what it has under these ids; true when it had any. */
export const eraseFrom = (file, ids) => {
  const events = fs.readFileSync(file, 'utf8').split('\n');
  const kept = events.filter((raw) => !ids.has(parseLine(raw)?.id));
  if (kept.length === events.length) return false;
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, kept.join('\n'), { mode: 0o600 });
  fs.renameSync(temp, file);
  return true;
};

/** What event files hold to show, the newest file first. `resetAt` is when the brain last started over in it. */
export const foldHistory = (files, { maxLines = HISTORY_LINES, tailBytes = HISTORY_TAIL_BYTES } = {}) => {
  const lines = [];
  const withdrawn = new Set();
  const work = new Map();
  const phone = new Map();
  let summary = null;
  let resetAt;
  let question;
  // A long nap may bring more notes than there are lines to show; they push nothing out and are not cut either.
  let counted = 0;
  for (const file of files) {
    const events = readTail(file, tailBytes).split('\n').map(parseLine).filter(Boolean).reverse();
    for (const event of events) {
      if (event.type === 'summary' && !summary) summary = { text: event.text, at: event.at };
      if (event.type === 'withdrawn') withdrawn.add(event.id);
      if (event.type === 'work' && !work.has(event.card.id)) work.set(event.card.id, event.card);
      if (event.type === 'phone' && !phone.has(event.card.id)) phone.set(event.card.id, event.card);
      if (event.type === 'line' && event.mark === 'reset') resetAt ??= event.at;
      // What was asked before a reset belongs to a talk that is over.
      if (event.type === 'question') question ??= event.question.open && !resetAt ? event.question : null;
      if (event.type !== 'line' || withdrawn.has(event.id)) continue;
      if (!event.napping && counted >= maxLines) continue;
      if (!event.napping) counted += 1;
      lines.push(event);
    }
    if (counted >= maxLines && summary) break;
  }
  const cards = [...work.values()].filter((card) => card.status !== 'withdrawn').slice(0, HISTORY_WORK).reverse();
  return { lines: lines.reverse(), summary, resetAt, question: question ?? undefined, work: cards, phone: [...phone.values()].slice(0, HISTORY_WORK).reverse() };
};

const localDate = (ms) => {
  const date = new Date(ms);
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

/**
 * Vega's conversation log: one JSON line per event in `<dir>/YYYY-MM-DD.jsonl`, readable only by the owner.
 * Files older than two weeks, and the oldest ones while all of them pass 50 MB, are deleted. Secrets after
 * `token=`, `password=`, `Authorization:` and the like are masked before a line is written. The pages Vega drew are
 * files of their own under `<dir>/pages`, so that a few of them do not push the lines out of the history tail.
 */
export function createConversationLog({ dir, now = Date.now, logger = console, maxAgeDays = MAX_AGE_DAYS, maxTotalBytes = MAX_TOTAL_BYTES }) {
  const pagesDir = path.join(dir, 'pages');
  let conversationId = null;
  let currentDate = null;
  let writesSincePrune = 0;

  const logFiles = () => {
    let names;
    try {
      names = fs.readdirSync(dir);
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
    return names
      .map((name) => ({ name, date: LOG_FILE.exec(name)?.[1] }))
      .filter((file) => file.date)
      .sort((a, b) => a.date.localeCompare(b.date));
  };

  const pageFiles = () => {
    let names;
    try {
      names = fs.readdirSync(pagesDir);
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
    return names.filter((name) => PAGE_FILE.test(name)).map((name) => {
      const file = path.join(pagesDir, name);
      const { size, mtimeMs } = fs.statSync(file);
      return { file, size, mtimeMs };
    });
  };

  const prunePages = () => {
    let total = 0;
    for (const page of pageFiles().sort((a, b) => b.mtimeMs - a.mtimeMs)) {
      total += page.size;
      if (total > maxTotalBytes || page.mtimeMs < now() - maxAgeDays * DAY_MS) fs.rmSync(page.file, { force: true });
    }
  };

  const prune = (today) => {
    prunePages();
    const cutoff = localDate(now() - maxAgeDays * DAY_MS);
    const files = logFiles();
    const kept = [];
    for (const file of files) {
      if (file.date < cutoff) fs.rmSync(path.join(dir, file.name), { force: true });
      else kept.push({ ...file, size: fs.statSync(path.join(dir, file.name)).size });
    }
    let total = kept.reduce((sum, file) => sum + file.size, 0);
    for (const file of kept) {
      if (total <= maxTotalBytes || file.date === today) break;
      fs.rmSync(path.join(dir, file.name), { force: true });
      total -= file.size;
    }
  };

  const write = (type, fields = {}) => {
    try {
      const at = now();
      const today = localDate(at);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      writesSincePrune += 1;
      if (today !== currentDate || writesSincePrune >= PRUNE_EVERY_WRITES) {
        currentDate = today;
        writesSincePrune = 0;
        prune(today);
      }
      const line = JSON.stringify({ at: new Date(at).toISOString(), conversationId, type, ...fields }, maskField);
      fs.appendFileSync(path.join(dir, `${today}.jsonl`), `${line}\n`, { mode: 0o600 });
    } catch (error) {
      logger.warn('[vega] conversation log write failed:', error.message);
    }
  };

  return {
    write,
    start() {
      if (conversationId) return;
      conversationId = crypto.randomUUID();
      write('conversation_start');
    },
    end() {
      if (!conversationId) return;
      write('conversation_end');
      conversationId = null;
    },
    /**
     * The newest shown lines, oldest first, and the summary of the last finished conversation, both as written:
     * masked. Lines are `line` events without a later `withdrawn` one, the summary the newest `summary` event, and
     * `work` and `phone` the newest state of each work card and phone card.
     */
    readHistory({ maxLines = HISTORY_LINES } = {}) {
      return foldHistory(logFiles().reverse().map(({ name }) => path.join(dir, name)), { maxLines });
    },
    /** Keeps a page Vega drew and returns the id its line names; null when it could not be written. */
    writePage(html) {
      try {
        const id = crypto.randomUUID();
        fs.mkdirSync(pagesDir, { recursive: true, mode: 0o700 });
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
        return null;
      }
    },
    /** Deletes the lines of these ids from the disk. */
    erase(ids) {
      for (const { name } of logFiles()) eraseFrom(path.join(dir, name), new Set(ids));
    },
    /** Deletes every day file and page: the shown history, the summary and the G8 events with them. */
    clear() {
      for (const page of pageFiles()) fs.rmSync(page.file, { force: true });
      for (const file of logFiles()) fs.rmSync(path.join(dir, file.name), { force: true });
      currentDate = null;
    },
    get conversationId() {
      return conversationId;
    },
  };
}
