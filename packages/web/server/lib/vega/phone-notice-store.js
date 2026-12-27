import { readJsonRecord, timesOf, writeJsonRecord } from './json-file.js';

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

const keysOf = (value) => new Set(Array.isArray(value) ? value.filter((key) => key && String(key) === key) : []);
const knownSettings = (value) =>
  Object.fromEntries(Object.keys(DEFAULT_NOTICE_SETTINGS).filter((key) => value?.[key] === true || value?.[key] === false).map((key) => [key, value[key]]));

/** What the phone was told, which turns are still open, and the owner's choices; written on every change. */
export function createPhoneNoticeStore({ file, now, logger }) {
  const saved = readJsonRecord(file, 'phone notices', logger);
  const sent = timesOf(saved.sent);
  const running = timesOf(saved.running);
  const muted = keysOf(saved.muted);
  const knownHosts = keysOf(saved.knownHosts);
  let settings = { ...DEFAULT_NOTICE_SETTINGS, ...knownSettings(saved.settings) };

  const write = () => {
    for (const [key, at] of sent) if (now() - at > SENT_KEPT_MS) sent.delete(key);
    const content = { settings, muted: [...muted], knownHosts: [...knownHosts], running: Object.fromEntries(running), sent: Object.fromEntries(sent) };
    writeJsonRecord(file, content);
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
