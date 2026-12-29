import fs from 'node:fs/promises';
import http from 'node:http';
import { text } from 'node:stream/consumers';

import { z } from 'zod';

const SERVICE_URL = 'http://127.0.0.1:8096';
// The service hashes a new video of ~100 MB before its first answer.
const ANSWER_MS = 30 * 1000;

const STORY = /^[a-z0-9_-]{1,100}$/;
const SHA = /^[0-9a-f]{64}$/;
const RANGE = /^bytes=(?:\d+-\d*|-\d+)$/;

// What the card asks. Without it the owner is asked about the video itself; a word unknown here asks that too.
const questionSchema = z.literal('publish');

const cardSchema = z.object({
  story: z.string().regex(STORY),
  title: z.string(),
  sha: z.string().regex(SHA).or(z.literal('')),
  has_video: z.boolean(),
  seconds: z.number().nullable(),
  bytes: z.number(),
  arrived_at: z.number(),
  turn: z.number().int(),
  note: z.string(),
  at: z.number(),
  text: z.string(),
  renewed: z.boolean(),
  undoable: z.boolean(),
  question: questionSchema.optional().catch(undefined),
  /** When the video is to go out, in Unix seconds. */
  publish_at: z.number().optional().catch(undefined),
  /** The session that makes the video, once the service names one. */
  session: z.object({ hostId: z.string().min(1), sessionId: z.string().min(1), title: z.string().optional() }).optional().catch(undefined),
});
// Work that waits for the owner's help. `story` is empty when it is about no single video. The service's `detail` is a
// technical line and stays there.
const stuckSchema = z.object({ story: z.string().regex(STORY).or(z.literal('')), text: z.string().min(1) });
const uploadSchema = z.object({ story: z.string(), title: z.string() });
const boardSchema = z.object({
  waiting: z.array(cardSchema),
  approved: z.array(cardSchema),
  fix: z.array(cardSchema),
  trash: z.array(cardSchema),
  note_limit: z.number().int(),
  // An entry that cannot be read must not take the videos with it.
  stuck: z.array(stuckSchema.nullable().catch(null)).catch([]),
  uploads: z.array(uploadSchema.nullable().catch(null)).catch([]),
});
const decisionSchema = z.object({
  story: z.string().regex(STORY),
  decision: z.enum(['approve', 'fix', 'trash', 'undo']),
  sha: z.string().regex(SHA).or(z.literal('')),
  turn: z.number().int(),
  note: z.string().default(''),
  /** The question the phone had on its screen. Never filled in here: an older app asked nothing about publishing. */
  question: questionSchema.optional(),
});
const refusalSchema = z.object({ error: z.string() });

export class ReviewError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Names the video of every stuck entry, as far as the board knows its title. */
const withStuckTitles = ({ uploads, stuck, ...board }) => {
  const { waiting, approved, fix, trash } = board;
  const titles = new Map([...uploads.filter(Boolean), ...waiting, ...approved, ...fix, ...trash].map(({ story, title }) => [story, title]));
  return { ...board, stuck: stuck.filter(Boolean).map((entry) => ({ ...entry, title: titles.get(entry.story) || entry.story })) };
};

const parseJson = (raw) => {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
};

/**
 * The video review service of this machine. Its key is read from `keyFile` for every request, so a renewed key works
 * at once; without the file this server has no reviews. A request to the service carries only what is built here:
 * nothing a client sent goes along except a checked story, sha, byte range and decision.
 */
export function createVideoReview({ keyFile, url = SERVICE_URL }) {
  const readKey = async () => {
    try {
      return (await fs.readFile(keyFile, 'utf8')).trim();
    } catch (error) {
      if (error.code === 'ENOENT') return '';
      throw new ReviewError(502, 'unavailable', `Onay anahtarı okunamadı (${error.code}).`);
    }
  };

  /** Resolves to the service's answer once its headers are in; the body is still to be read. */
  const ask = async (route, { method = 'GET', headers = {}, body, signal } = {}) => {
    const key = await readKey();
    if (!key) throw new ReviewError(404, 'off', 'Bu sunucuda video onayı yok.');
    return new Promise((resolve, reject) => {
      const request = http.request(`${url}/client${route}`, { method, signal, agent: false, headers: { ...headers, Authorization: `Bearer ${key}` } });
      const late = setTimeout(() => request.destroy(new Error('timeout')), ANSWER_MS);
      request.on('response', (response) => {
        clearTimeout(late);
        resolve(response);
      });
      request.on('error', () => {
        clearTimeout(late);
        reject(new ReviewError(502, 'unreachable', 'Onay servisine ulaşılamadı.'));
      });
      request.end(body);
    });
  };

  // The service's own 401 or 403 is about this server's key; passed on, it would read as the phone being signed out.
  const unavailable = (status) => new ReviewError(502, 'unavailable', `Onay servisi cevap vermedi (${status}).`);

  const readBoard = async (response) => {
    const raw = await text(response).catch(() => '');
    const { statusCode } = response;
    const answer = parseJson(raw);
    if (statusCode === 400 || statusCode === 409) {
      const message = refusalSchema.safeParse(answer).data?.error ?? 'Karar kaydedilmedi.';
      throw new ReviewError(statusCode, statusCode === 409 ? 'changed' : 'refused', message);
    }
    if (statusCode !== 200) throw unavailable(statusCode);
    const board = boardSchema.safeParse(answer);
    if (!board.success) throw new ReviewError(502, 'unavailable', 'Onay servisinin cevabı okunamadı.');
    return withStuckTitles(board.data);
  };

  return {
    board: async () => readBoard(await ask('/board', { signal: AbortSignal.timeout(ANSWER_MS) })),

    /** Sends the owner's decision and answers with the new board. */
    async decide(input) {
      const decision = decisionSchema.safeParse(input);
      if (!decision.success) throw new ReviewError(400, 'refused', 'Karar okunamadı.');
      const body = JSON.stringify(decision.data);
      const headers = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) };
      return readBoard(await ask('/decision', { method: 'POST', headers, body, signal: AbortSignal.timeout(ANSWER_MS) }));
    },

    /** The open video as an unread stream with status 200, 206 or 416; `signal` ends it. */
    async video({ story, sha, range, signal }) {
      if (!STORY.test(story) || !SHA.test(sha)) throw new ReviewError(404, 'gone', 'Video bulunamadı.');
      const headers = RANGE.test(range ?? '') ? { Range: range } : {};
      const response = await ask(`/video/${story}/${sha}.mp4`, { headers, signal });
      if ([200, 206, 416].includes(response.statusCode)) return response;
      response.destroy();
      if (response.statusCode === 404) throw new ReviewError(404, 'gone', 'Bu video değişti ya da silindi.');
      throw unavailable(response.statusCode);
    },
  };
}
