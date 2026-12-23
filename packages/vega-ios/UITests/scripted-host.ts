// Plays the computer for the UI tests and prints the link to pair with: bun packages/vega-ios/UITests/scripted-host.ts [port]
import type { ServerWebSocket } from 'bun';

type Line = { id: string; role: string; text: string; final: boolean; at: number; source?: string; page?: { html: string } };
type Item = {
  id: string; jobId: string; kind: string; title: string; detail: string;
  critical?: boolean; irreversible?: boolean; approvalType?: { kind: string; tool: string; rule: string };
};
type Outgoing =
  | { type: 'history'; lines: Line[] }
  | { type: 'jobs'; jobs: typeof jobs }
  | { type: 'pending'; item: Item | null }
  | { type: 'state'; state: string; voiceAvailable: boolean; reason: null }
  | ({ type: 'transcript' } & Line);
type Incoming = { type: string; text: string; decision: string; answer: string };

const port = Number(process.argv[2] ?? 3104);
const LABEL = 'Deneme bilgisayarı';
const LONG_ANSWER =
  'Derleme bitti ve testlerin hepsi geçti. Yalnız ödeme ekranındaki uzun açıklama küçük telefonlarda iki satıra sığmıyor, bu yüzden metni kısalttım ve satır aralığını biraz açtım. İstersen eski halini geri getirebilirim, istersen de aynı düzeltmeyi öteki ekranlara da uygularım.';
const jobs = [
  { id: 'j1', hostLabel: LABEL, sessionId: 'ses_1', title: 'Ödeme ekranı düzeni', status: 'running', startedAt: Date.now() - 60_000, step: { kind: 'write', detail: 'odeme-ekrani-uzun-aciklama.tsx' } },
  { id: 'j2', hostLabel: LABEL, sessionId: 'ses_2', title: 'Haftalık rapor', status: 'done', startedAt: Date.now() - 120_000 },
];
const history = [
  { id: 'h1', role: 'user', text: 'Ödeme ekranındaki derleme bitti mi, küçük telefonlarda nasıl görünüyor?', final: true, at: Date.now() - 180_000 },
  { id: 'h2', role: 'vega', source: 'manager', text: LONG_ANSWER, final: true, at: Date.now() - 150_000 },
];
const page = '<h1>Haftalık özet</h1><p>Bu hafta 12 iş bitti.</p><table><tr><th>Proje</th><th>İş</th></tr><tr><td>Ödeme</td><td>7</td></tr><tr><td>Rapor</td><td>5</td></tr></table>'
  + '<p>Ödeme ekranındaki uzun açıklama küçük telefonlarda iki satıra sığmıyordu, metin kısaldı.</p>'.repeat(8);
const pending = new Map<string, Item>([
  ['izin', { id: 'p1', jobId: 'j1', kind: 'permission', title: 'Eski yedekleri sil', detail: 'rm -rf /srv/yedek/2025-eski-yedekler-ve-gecici-dosyalar', critical: true, irreversible: true, approvalType: { kind: 'tool', tool: 'bash', rule: 'delete' } }],
  ['soru', { id: 'q1', jobId: 'j1', kind: 'question', title: 'Hangi renk kullanılsın?', detail: 'Turuncu düğme beyaz zeminde daha okunaklı, mavi düğme öteki ekranlarla aynı.' }],
]);

const link = () => {
  const body = {
    v: 2, pairingId: 'pair_scripted', secret: 'scripted', label: LABEL,
    candidates: [{ type: 'lan', url: `http://127.0.0.1:${port}`, priority: 10 }],
  };
  return `openchamber://connect?v=2&p=${Buffer.from(JSON.stringify(body)).toString('base64url')}`;
};

let count = 0;
const receive = (ws: ServerWebSocket, message: Incoming) => {
  const send = (body: Outgoing) => ws.send(JSON.stringify(body));
  const say = (role: string, text: string, extra: Pick<Line, 'source' | 'page'> = {}) => send({ type: 'transcript', id: `l${++count}`, role, text, final: true, at: Date.now(), ...extra });
  const state = (name: string) => send({ type: 'state', state: name, voiceAvailable: true, reason: null });
  const ask = (item: Item | null) => send({ type: 'pending', item });
  switch (message.type) {
    case 'hello':
      send({ type: 'history', lines: history });
      send({ type: 'jobs', jobs });
      ask(null);
      return state('asleep');
    case 'wake':
      return state('listening');
    case 'sleep':
      return state('asleep');
    case 'approve':
      ask(null);
      return say('narrator', message.decision === 'approve' ? 'Onayın geldi, iş sürüyor.' : 'Reddettin, iş durdu.');
    case 'answer':
      ask(null);
      return say('narrator', `Yanıtın iletildi: ${message.answer}`);
    case 'text': {
      say('user', message.text);
      if (message.text === 'kop') return ws.close();
      if (message.text === 'sayfa') return say('vega', 'Haftalık özet', { source: 'manager', page: { html: page } });
      const item = pending.get(message.text);
      if (item) return ask(item);
      return say('vega', LONG_ANSWER, { source: 'talker' });
    }
  }
};

Bun.serve({
  port,
  hostname: '127.0.0.1',
  fetch(request, server) {
    const { pathname } = new URL(request.url);
    if (pathname === '/api/vega/ws' && server.upgrade(request)) return;
    switch (pathname) {
      case '/health':
        return Response.json({ status: 'ok' });
      case '/auth/url-token':
        return Response.json({ token: 'scripted' });
      case '/api/client-auth/pairing/redeem':
        return Response.json({ server: { label: LABEL }, clientToken: 'scripted' });
      case '/api/client-auth/connection/candidates':
        return Response.json({ label: LABEL, candidates: [] });
      default:
        return new Response(null, { status: 404 });
    }
  },
  websocket: { message: (ws, text) => receive(ws, JSON.parse(String(text))) },
});
console.log(link());
