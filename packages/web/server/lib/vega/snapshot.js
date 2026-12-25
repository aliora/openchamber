import { maskSecrets } from './secret-mask.js';

const MAX_JOBS = 8;
const MAX_SESSIONS = 6;
const MAX_NAMES = 60;
const MAX_TITLE_CHARS = 60;
const MAX_RESULT_CHARS = 1200;
// Always part of the talk, and often misheard.
const OWN_NAMES = ['OpenChamber', 'Vega', 'Opus', 'Sonnet', 'Haiku'];
const SESSION_STATES = { running: 'çalışıyor', 'waiting-input': 'cevap bekliyor', 'waiting-permission': 'izin bekliyor' };
const JOB_STATES = { running: 'çalışıyor', waiting: 'bekliyor', done: 'bitti', error: 'hata verdi' };

const short = (text, max = MAX_TITLE_CHARS) => maskSecrets(String(text ?? '')).replace(/\s+/g, ' ').trim().slice(0, max);
const listOr = (rows, none) => (rows.length > 0 ? rows.join('; ') : none);

/** What a listener should recognise. The user's own names come before the projects, so the limit never drops them. */
export const namesToKnow = ({ hosts, projectNames, knownNames = [] }) =>
  [...new Set([...OWN_NAMES, ...knownNames, ...hosts.map(({ label }) => label), ...projectNames].map((name) => short(name)))].slice(0, MAX_NAMES);

/** What the talking model may answer from by itself; anything missing here is handed over. */
export function buildSnapshot({ hosts, projectNames, knownNames, jobs, sessions, pending, working, lastResult }) {
  const lines = [
    'DURUM',
    `Adlar: ${namesToKnow({ hosts, projectNames, knownNames }).join(', ')}.`,
    `Makineler: ${listOr(hosts.map(({ label, online }) => `${label} ${online ? 'açık' : 'ulaşılamıyor'}`), 'yok')}.`,
    `Vega'nın işleri: ${listOr(
      jobs.slice(-MAX_JOBS).map((job) => `${short(job.title)} (${job.hostLabel}, ${JOB_STATES[job.status] ?? job.status}${job.step?.detail ? `, ${short(job.step.detail)}` : ''})`),
      'yok',
    )}.`,
    `Açık oturumlar: ${listOr(
      sessions.filter((row) => !row.parentID && SESSION_STATES[row.state]).slice(0, MAX_SESSIONS).map((row) => `${short(row.title)} (${row.hostLabel}, ${SESSION_STATES[row.state]})`),
      'yok',
    )}.`,
  ];
  if (pending) lines.push(`Kullanıcının ekranında bekleyen: ${short(pending.title)}.`);
  if (working) lines.push(`Arkada yapılan: ${short(working)}. Bitmedi, sonucunu söyleme.`);
  if (lastResult) lines.push(`SONUÇ (arkadan gelen son cevap, kullanıcıya okundu): ${short(lastResult, MAX_RESULT_CHARS)}`);
  return lines.join('\n');
}
