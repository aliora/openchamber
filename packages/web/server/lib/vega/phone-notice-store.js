import fs from 'node:fs';
import path from 'node:path';

const SENT_KEPT_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_MUTED = 500;

const DEFAULT_NOTICE_SETTINGS = Object.freeze({
  asks: true,
  finished: true,
  failed: true,
  undelivered: true,
  accounts: true,
  scheduled: true,
  scheduledStarted: false,
  hostOffline: true,
  atComputer: true,
});

const isRecord = (value) => Object(value) === value && !Array.isArray(value);
const timesOf = (value) => new Map(Object.entries(isRecord(value) ? value : {}).filter(([, at]) => Number.isFinite(at)));
const keysOf = (value) => new Set(Array.isArray(value) ? value.filter((key) => key && String(key) === key) : []);
const knownSettings = (value) =>
  Object.fromEntries(Object.keys(DEFAULT_NOTICE_SETTINGS).filter((key) => value?.[key] === true || value?.[key] === false).map((key) => [key, value[key]]));

const readFile = (file, logger) => {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
  try {
    const parsed = JSON.parse(raw);
    if (isRecord(parsed)) return parsed;
  } catch {
    // Handled with the other unreadable shapes below.
  }
  // Keep the unreadable file for inspection; the next write would otherwise overwrite it.
  const aside = `${file}.corrupt-${Date.now()}`;
  fs.renameSync(file, aside);
  logger.warn(`[vega] phone notices file was unreadable, moved to ${aside}`);
  return {};
};

/** What the phone was told, which turns are still open, and the owner's choices; written on every change. */
export function createPhoneNoticeStore({ file, now, logger }) {
  const saved = readFile(file, logger);
  const sent = timesOf(saved.sent);
  const running = timesOf(saved.running);
  const muted = keysOf(saved.muted);
  const knownHosts = keysOf(saved.knownHosts);
  let settings = { ...DEFAULT_NOTICE_SETTINGS, ...knownSettings(saved.settings) };

  const write = () => {
    for (const [key, at] of sent) if (now() - at > SENT_KEPT_MS) sent.delete(key);
    const content = { settings, muted: [...muted], knownHosts: [...knownHosts], running: Object.fromEntries(running), sent: Object.fromEntries(sent) };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify(content, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(temp, file);
  };

  return {
    settings: () => settings,
    configure(patch) {
      settings = { ...settings, ...knownSettings(patch) };
      write();
    },
    muted: () => [...muted],
    isMuted: (key) => muted.has(key),
    mute(key, on) {
      muted.delete(key);
      if (on) muted.add(key);
      for (const oldest of [...muted].slice(0, -MAX_MUTED)) muted.delete(oldest);
      write();
    },
    isKnownHost: (hostId) => knownHosts.has(hostId),
    knowHost(hostId) {
      if (knownHosts.has(hostId)) return;
      knownHosts.add(hostId);
      write();
    },
    running: () => [...running.keys()],
    startedAt: (key) => running.get(key),
    started(key, at) {
      running.set(key, at);
      write();
    },
    ended(key) {
      if (running.delete(key)) write();
    },
    wasSent: (key, withinMs = SENT_KEPT_MS) => sent.has(key) && now() - sent.get(key) < withinMs,
    markSent(key) {
      sent.set(key, now());
      write();
    },
  };
}
