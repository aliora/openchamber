import { maskSecrets } from './secret-mask.js';

const QUOTA = /hit your .*limit|usage limit|rate.?limit|quota|out of usage|too many requests|\b429\b/i;
const AUTH = /authenticat|unauthori[sz]ed|\b401\b|invalid (?:api key|token|x-api-key)|not logged in|sign in|log in|oauth|credential/i;
const UNREACHABLE = /ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT|ECONNRESET|fetch failed|socket hang up|unreachable/i;
const TIMEOUT = /timeout|timed out|did not become idle/i;
const STOPPED = /stopped before the turn finished|EngineExited|ended the turn with an error/i;
const PERMISSION = /PermissionDenied|needed the "[^"]+" permission/i;
const WEEKLY = /weekly/i;
const RESET = /resets\s+(?:(\w{3})\s+(\d{1,2})\s+at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i;
const MONTHS = { jan: 'Ocak', feb: 'Şubat', mar: 'Mart', apr: 'Nisan', may: 'Mayıs', jun: 'Haziran', jul: 'Temmuz', aug: 'Ağustos', sep: 'Eylül', oct: 'Ekim', nov: 'Kasım', dec: 'Aralık' };
const MAX_DETAIL_CHARS = 80;
const RECENT_RECORDS = 3;
// Engines other than Claude Code, by the name their account goes by.
const ENGINE_NAMES = { codex: 'Codex', antigravity: 'Antigravity', opencode: 'OpenCode' };

const pad = (value) => String(value).padStart(2, '0');

/** "resets 2:40am (Europe/Istanbul)" → "02:40"; "resets Dec 19 at 12pm" → "19 Aralık 12:00"; else null. */
export function parseReset(message) {
  const match = RESET.exec(String(message ?? ''));
  if (!match) return null;
  const [, month, day, hour, minute = '00', half] = match;
  const hours = (Number(hour) % 12) + (half.toLowerCase() === 'pm' ? 12 : 0);
  const time = `${pad(hours)}:${minute}`;
  const monthName = month ? MONTHS[month.toLowerCase()] : null;
  return monthName ? `${day} ${monthName} ${time}` : time;
}

/** An error's first line, secrets masked before it is clipped, short enough to say. */
export const failureDetail = (text) => {
  const line = maskSecrets(String(text ?? '').split('\n')[0]).trim();
  return line.length > MAX_DETAIL_CHARS ? `${line.slice(0, MAX_DETAIL_CHARS - 1)}…` : line;
};

/**
 * What went wrong, said in one short Turkish sentence: what happened, when it clears, what can be done.
 * `engine` is whose account failed, Claude's when it is not known.
 * `kind` is quota | auth | unreachable | timeout | stopped | permission | failed.
 */
export function describeFailure(message, { hostLabel, engine } = {}) {
  const text = String(message ?? '');
  const other = ENGINE_NAMES[engine];
  if (QUOTA.test(text)) {
    const resetsAt = parseReset(text);
    const windowName = WEEKLY.test(text) ? 'haftalık' : '5 saatlik';
    const when = resetsAt ? `${resetsAt} itibarıyla yenileniyor` : 'ne zaman yenileneceğini söylemedi';
    return { kind: 'quota', resetsAt, line: `${other ? `${other} hesabının` : `Claude'un ${windowName}`} kotası doldu; ${when}.` };
  }
  if (AUTH.test(text)) return { kind: 'auth', resetsAt: null, line: `${other ?? 'Claude'} hesabının girişi düşmüş; ekrandan yeniden giriş yapman lazım.` };
  if (UNREACHABLE.test(text)) {
    const where = hostLabel ? `${hostLabel} makinesine` : 'Makineye';
    return { kind: 'unreachable', resetsAt: null, line: `${where} ulaşamıyorum; kapalı olabilir ya da ağ yok.` };
  }
  if (TIMEOUT.test(text)) return { kind: 'timeout', resetsAt: null, line: 'Cevap zamanında gelmedi; biraz sonra yeniden deneyelim.' };
  if (STOPPED.test(text)) return { kind: 'stopped', resetsAt: null, line: 'Oturum yarıda durdu; istersen yeniden denerim.' };
  if (PERMISSION.test(text)) return { kind: 'permission', resetsAt: null, line: 'Oturum soramadığı bir izne takılıp durdu.' };
  return { kind: 'failed', resetsAt: null, line: `Oturum hata verdi: ${failureDetail(text) || 'nedenini söylemedi'}.` };
}

/** The error of the turn that just ended, when the session's newest outcome record says it failed. */
export async function failedTurn(hosts, hostId, sessionId) {
  const route = `/api/session/${encodeURIComponent(sessionId)}/message?limit=${RECENT_RECORDS}`;
  // Reading the outcome only adds detail; a turn whose record cannot be read keeps the answer it gave.
  const page = await hosts.getJson(hostId, route).catch(() => null);
  const outcome = (page?.data ?? []).find((record) => record.type === 'idle');
  if (outcome?.outcome !== 'failed') return null;
  return outcome.error?.message || outcome.error?.type || 'oturum hatayla bitti';
}

/** Sends a prompt, waits for the turn and returns its answer, or throws the turn's own error when it failed. */
export async function sendAndWait(hosts, hostId, { sessionId, prompt, timeoutSec }) {
  const result = await hosts.execute(hostId, 'session.send', { sessionId, prompt, wait: true, lastAssistant: true, timeout: timeoutSec });
  const failure = await failedTurn(hosts, hostId, sessionId);
  if (failure) throw new Error(failure);
  return result?.lastAssistantMessage?.text ?? '';
}

// Google's answer to a Gemini key it does not accept, at setup or as the close of a live session. Vertex answers a key
// it does not know with 1008 'API keys are not supported by this API. Expected OAuth2 access token'.
export const KEY_REJECTED_PATTERN =
  /api key not valid|api_key_invalid|invalid api key|api keys are not supported|unauthenticated|unauthorized|permission denied|\b40[13]\b/i;
