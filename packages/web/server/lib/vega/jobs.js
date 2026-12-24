import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const MAX_KEPT_JOBS = 50;
const MAX_FINISHED_IN_SUMMARY = 3;

const readPersisted = (persistPath) => {
  if (!persistPath) return [];
  let raw;
  try {
    raw = fs.readFileSync(persistPath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed?.jobs) ? parsed.jobs : [];
  } catch {
    // Keep the unreadable file for inspection; the next write would otherwise overwrite it.
    const aside = `${persistPath}.corrupt-${Date.now()}`;
    fs.renameSync(persistPath, aside);
    console.warn(`[vega] jobs file was unreadable, moved to ${aside}`);
    return [];
  }
};

const writeAtomically = (persistPath, jobs) => {
  fs.mkdirSync(path.dirname(persistPath), { recursive: true });
  const temp = `${persistPath}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify({ jobs }, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temp, persistPath);
};

const titles = (jobs) => jobs.map((job) => `${job.title} (${job.hostLabel})`).join(', ');

/**
 * Jobs Vega follows: one per agent session it started or was told about. Persisted on every change so
 * a server restart picks the running ones up again.
 */
export function createJobStore({ now = Date.now, persistPath } = {}) {
  const jobs = new Map(readPersisted(persistPath).map((job) => [job.id, job]));
  const listeners = new Set();

  const changed = () => {
    const kept = [...jobs.values()].slice(-MAX_KEPT_JOBS);
    if (kept.length < jobs.size) {
      jobs.clear();
      for (const job of kept) jobs.set(job.id, job);
    }
    if (persistPath) writeAtomically(persistPath, kept);
    for (const listener of listeners) listener(kept);
  };

  const getOrThrow = (jobId) => {
    const job = jobs.get(jobId);
    if (!job) throw new Error(`unknown job: ${jobId}`);
    return job;
  };

  return {
    add({ hostId, hostLabel, sessionId, title, directory, chatId }) {
      const job = {
        id: `job-${crypto.randomUUID().slice(0, 8)}`,
        hostId,
        hostLabel,
        sessionId,
        title,
        directory,
        chatId,
        status: 'running',
        startedAt: now(),
      };
      jobs.set(job.id, job);
      changed();
      return job;
    },

    get(jobId) {
      return jobs.get(jobId);
    },

    update(jobId, patch) {
      const job = { ...getOrThrow(jobId), ...patch };
      if ((patch.status === 'done' || patch.status === 'error') && !job.endedAt) job.endedAt = now();
      jobs.set(jobId, job);
      changed();
      return job;
    },

    setPending(jobId, pending) {
      const job = getOrThrow(jobId);
      const next = { ...job, status: pending ? 'waiting' : 'running' };
      if (pending) next.pending = pending;
      else delete next.pending;
      jobs.set(jobId, next);
      changed();
      return next;
    },

    findBySession(hostId, sessionId) {
      return [...jobs.values()].find((job) => job.hostId === hostId && job.sessionId === sessionId);
    },

    list() {
      return [...jobs.values()];
    },

    summary() {
      const all = [...jobs.values()];
      const running = all.filter((job) => job.status === 'running');
      const waiting = all.filter((job) => job.status === 'waiting');
      const finished = all.filter((job) => job.status === 'done' || job.status === 'error').slice(-MAX_FINISHED_IN_SUMMARY);
      const parts = [];
      if (running.length) parts.push(`${running.length} iş sürüyor: ${titles(running)}`);
      if (waiting.length) parts.push(`${waiting.length} iş cevap bekliyor: ${titles(waiting)}`);
      const done = finished.filter((job) => job.status === 'done');
      const failed = finished.filter((job) => job.status === 'error');
      if (done.length) parts.push(`${done.length} bitti: ${titles(done)}`);
      if (failed.length) parts.push(`${failed.length} hatayla bitti: ${titles(failed)}`);
      return parts.length ? `${parts.join('; ')}.` : 'Takipte iş yok.';
    },

    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
