import http from 'node:http';
import { Readable } from 'node:stream';

const CHUNK = 256 * 1024;
const NOTE_LIMIT = 1000;
const GROUP_OF = { approve: 'approved', fix: 'fix', trash: 'trash', undo: 'waiting' };
const FORBIDDEN = /^(?:x-forwarded-|x-real-ip|tailscale-|forwarded|via)/;

export const reviewCard = (over = {}) => ({
  story: 'ornek', title: 'Örnek hikâye', sha: 'a'.repeat(64), has_video: true, seconds: 58, bytes: 0, arrived_at: 1, turn: 0,
  note: '', at: 0, text: '', renewed: false, undoable: false, ...over,
});

/**
 * Stand-in for the video review service, with the refusals of the real one. `video` is what every card's file holds.
 * `seen` lists each request with its headers, `decisions` what was decided, `open` how many videos are being sent.
 */
export async function startFakeReviewService({ key, cards = [], video = Buffer.from('0123456789'), port = 0 } = {}) {
  const service = { key, cards, seen: [], decisions: [], open: 0, sent: 0 };

  const board = () => {
    const groups = { waiting: [], approved: [], fix: [], trash: [], uploads: [{ story: 'eski', state: 'scheduled' }], stuck: [{ story: 'eski', text: 'takıldı' }], note_limit: NOTE_LIMIT };
    for (const { group = 'waiting', ...card } of service.cards) groups[group].push({ ...card, bytes: card.sha ? video.length : 0, extra: 'ignored' });
    return groups;
  };

  const sendVideo = (req, res, sha) => {
    if (!service.cards.some((card) => card.sha === sha)) return res.writeHead(404).end();
    const [, from, to] = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '') ?? [];
    const first = from ? Number(from) : to ? Math.max(0, video.length - Number(to)) : 0;
    const last = from && to ? Math.min(Number(to), video.length - 1) : video.length - 1;
    if (req.headers.range && first > last) return res.writeHead(416, { 'Content-Range': `bytes */${video.length}`, 'Content-Length': 0 }).end();
    res.writeHead(req.headers.range ? 206 : 200, {
      'Content-Type': 'video/mp4',
      'Content-Length': last - first + 1,
      'Accept-Ranges': 'bytes',
      'X-Service': 'internal',
      ...(req.headers.range && { 'Content-Range': `bytes ${first}-${last}/${video.length}` }),
    });
    service.open += 1;
    res.on('close', () => { service.open -= 1; });
    const parts = function* () {
      for (let at = first; at <= last; at += CHUNK) {
        const part = video.subarray(at, Math.min(at + CHUNK, last + 1));
        service.sent += part.length;
        yield part;
      }
    };
    return Readable.from(parts()).pipe(res);
  };

  const decide = (input) => {
    const card = service.cards.find((entry) => entry.story === input.story);
    if (!card || card.sha !== input.sha || card.turn !== input.turn) return [409, { error: 'Bu video değişti.' }];
    if (input.decision === 'fix' && !input.note.trim()) return [400, { error: 'Düzeltme notu gerekli.' }];
    if (![undefined, 'publish'].includes(input.question)) return [400, { error: 'Soru tanınmadı.' }];
    service.decisions.push(input);
    if (input.decision === 'approve' && card.question !== input.question) {
      card.turn += 1;
      return [200, board()];
    }
    Object.assign(card, { group: GROUP_OF[input.decision], note: input.note, turn: card.turn + 1, undoable: input.decision !== 'undo' });
    return [200, board()];
  };

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    service.seen.push({ method: req.method, url: req.url, headers: req.headers });
    const answer = (status, content) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(content));
    if (Object.keys(req.headers).some((name) => FORBIDDEN.test(name))) return answer(403, { error: 'forbidden' });
    if (service.answer) return answer(...service.answer);
    if (req.headers.authorization !== `Bearer ${service.key}`) return answer(401, { error: 'key' });
    if (req.url === '/client/board') return answer(200, board());
    if (req.url === '/client/decision') return answer(...decide(JSON.parse(Buffer.concat(chunks).toString())));
    const [, sha] = /^\/client\/video\/[a-z0-9_-]+\/([0-9a-f]{64})\.mp4$/.exec(req.url) ?? [];
    return sendVideo(req, res, sha);
  });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  service.url = `http://127.0.0.1:${server.address().port}`;
  service.stop = async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  };
  return service;
}
