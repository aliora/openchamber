import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

const COMPANION_DIR = '🔮 850-Companion';
const COMPANION_FILES = ['Core.md', 'Kurallar.md', 'Last-Session.md', 'Threads.md'];
const MAX_CHARS_PER_FILE = 6000;
const LAST_SESSION = `${COMPANION_DIR}/Last-Session.md`;
const THREADS = `${COMPANION_DIR}/Threads.md`;
const VEGA_THREAD_HEADING = '### Vega';

const lastJournalEntry = (text) => {
  const start = text.lastIndexOf('\n## ');
  return start === -1 ? text : text.slice(start + 1);
};

/** Companion notes the manager gets as plain text: it runs without tools, so the server reads them. */
export async function readCompanionMemory(vaultDir) {
  if (!vaultDir) return [];
  const read = async (name) => {
    try {
      return await fs.readFile(path.join(vaultDir, COMPANION_DIR, name), 'utf8');
    } catch {
      return null;
    }
  };
  const memory = [];
  for (const name of COMPANION_FILES) {
    const text = await read(name);
    if (text) memory.push({ name, text: text.slice(0, MAX_CHARS_PER_FILE) });
  }
  const journal = await read('Journal.md');
  if (journal) memory.push({ name: 'Journal.md (son giriş)', text: lastJournalEntry(journal).slice(0, MAX_CHARS_PER_FILE) });
  return memory;
}

const runBeyin = (vaultDir, args, stdin) =>
  new Promise((resolve, reject) => {
    const child = execFile(
      'python3',
      [path.join(vaultDir, 'beyin.py'), '--vault', vaultDir, ...args],
      { cwd: vaultDir, timeout: 30000, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(`beyin.py ${args[0]} failed: ${String(stderr || error.message).trim().slice(0, 300)}`));
          return;
        }
        resolve(stdout);
      },
    );
    if (stdin !== undefined) child.stdin.end(stdin);
  });

const readNote = async (vaultDir, source) => JSON.parse(await runBeyin(vaultDir, ['note-read', source]));

const editNote = (vaultDir, source, sha256, edits) =>
  runBeyin(vaultDir, ['note-edit', '--file', '-'], JSON.stringify({ source, expected_sha256: sha256, edits }));

const cardEdit = (content, card) => {
  const firstCard = content.match(/^## .*$/m)?.[0];
  if (firstCard) return { old: firstCard, new: `${card}\n\n${firstCard}` };
  const firstLine = content.split('\n')[0];
  return { old: firstLine, new: `${firstLine}\n\n${card}` };
};

const threadEdit = (content, body) => {
  const section = `${VEGA_THREAD_HEADING}\n${body.trim()}\n`;
  const start = content.indexOf(`${VEGA_THREAD_HEADING}\n`);
  if (start !== -1) {
    const rest = content.slice(start + VEGA_THREAD_HEADING.length);
    const nextHeading = rest.search(/\n#{2,3} /);
    if (nextHeading === -1) return { old: content.slice(start), new: section };
    return { old: content.slice(start, start + VEGA_THREAD_HEADING.length + nextHeading + 1), new: `${section}\n` };
  }
  const active = content.match(/^## Active Threads$/m)?.[0];
  if (!active) return null;
  return { old: active, new: `${active}\n\n${section.trimEnd()}` };
};

const pad = (value) => String(value).padStart(2, '0');
const cardHeading = (date, sessionId) =>
  `## ${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())} · Vega · ${String(sessionId).slice(0, 8)}`;

/**
 * Writes Vega's Last-Session card and its Threads entry through the vault's own `beyin.py note-edit`,
 * with fixed arguments and no shell. A vault without `beyin.py` is skipped.
 */
export async function writeCompanionMemory({ vaultDir, memory, sessionId, now = () => new Date() }) {
  if (!vaultDir) return { skipped: 'no vault configured' };
  try {
    await fs.access(path.join(vaultDir, 'beyin.py'));
  } catch {
    return { skipped: 'beyin.py not found' };
  }
  const written = [];
  if (memory.card.trim()) {
    const note = await readNote(vaultDir, LAST_SESSION);
    await editNote(vaultDir, LAST_SESSION, note.sha256, [cardEdit(note.content, `${cardHeading(now(), sessionId)}\n\n${memory.card.trim()}`)]);
    written.push(LAST_SESSION);
  }
  if (memory.threads.trim()) {
    const note = await readNote(vaultDir, THREADS);
    const edit = threadEdit(note.content, memory.threads);
    if (edit) {
      await editNote(vaultDir, THREADS, note.sha256, [edit]);
      written.push(THREADS);
    }
  }
  return { written };
}
