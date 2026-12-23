// Plays the computer for the UI tests and prints the link to pair with: bun packages/vega-ios/UITests/scripted-host.ts [port]
// GET /scene/<name> shows one of the scenes below on the connected phone.
import type { ServerWebSocket } from 'bun';

type Line = { id: string; role: string; text: string; final: boolean; at: number; source?: string; page?: { html: string } };
type Item = {
  id: string; jobId: string; kind: string; title: string; detail: string;
  critical?: boolean; irreversible?: boolean; approvalType?: { kind: string; tool: string; rule: string };
};
type Step = { id: string; text: string; status: string; steps?: Step[] };
type Card = { id: string; title: string; status: string; startedAt: number; endedAt?: number; steps: Step[] };
type Session = { id: string; title: string; status: string; parentID?: string; step?: string; updatedAt: number };
type SessionHost = { id: string; label: string; online: boolean; sessions: Session[] };
type Outgoing =
  | { type: 'work'; cards: Card[] }
  | { type: 'work.card'; card: Card }
  | { type: 'sessions'; hosts: SessionHost[] }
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

const phones = new Set<ServerWebSocket>();
const show = (body: Outgoing) => phones.forEach((phone) => phone.send(JSON.stringify(body)));
const setState = (name: string) => show({ type: 'state', state: name, voiceAvailable: true, reason: null });
const done = (id: string, text: string): Step => ({ id, text, status: 'done' });
const running = (id: string, text: string, steps?: Step[]): Step => ({ id, text, status: 'running', ...(steps && { steps }) });
const steps = [done('s1', "Pi5'e bağlanıyor"), done('s2', 'Yedek kayıtlarını okuyor'), done('s3', 'Boş alanı ölçüyor')];
const card = (change: Partial<Card> = {}): Card => ({ id: 'w1', title: 'Pi5 yedeğini kontrol et', status: 'running', startedAt: Date.now() - 23_000, steps: [...steps.slice(0, 2), running('s3', 'Boş alanı ölçüyor')], ...change });
const finished = () => card({ status: 'done', startedAt: Date.now() - 54_000, endedAt: Date.now(), steps });
const subSessions = () => card({
  title: 'Ödeme ekranını düzelt', steps: [
    done('s1', 'Projeyi inceliyor'),
    running('s2', 'Tasarım yardımcısı', [done('s2a', 'Ekranı okuyor'), running('s2b', 'Satır aralığını düzenliyor')]),
    running('s3', 'Test yardımcısı', [running('s3a', 'Testleri çalıştırıyor')]),
  ],
});
const sessionHosts = (): SessionHost[] => [
  { id: 'a', label: LABEL, online: true, sessions: [
    { id: 'ses_1', title: 'Ödeme ekranı düzeni', status: 'running', step: 'Testleri çalıştırıyor', updatedAt: Date.now() },
    { id: 'ses_1a', title: 'Tasarım yardımcısı', status: 'running', parentID: 'ses_1', step: 'Satır aralığını düzenliyor', updatedAt: Date.now() },
    { id: 'ses_1b', title: 'Test yardımcısı', status: 'done', parentID: 'ses_1', updatedAt: Date.now() },
    { id: 'ses_2', title: 'Haftalık rapor', status: 'waiting', step: 'Onayını bekliyor', updatedAt: Date.now() },
    { id: 'ses_3', title: 'Sunucu günlükleri', status: 'error', updatedAt: Date.now() },
  ] },
  { id: 'b', label: 'Ev sunucusu', online: true, sessions: [] },
  { id: 'c', label: 'Oyun bilgisayarı', online: false, sessions: [] },
];
const talk = [
  { id: 'k1', role: 'user', text: 'Pi5 yedeği alınmış mı?', final: true, at: Date.now() - 200_000 },
  { id: 'k2', role: 'vega', source: 'ack', text: 'Bakıyorum.', final: true, at: Date.now() - 190_000 },
];
const RESULT = 'Yedek bu gece alınmış, sorun yok. Diskte yüz on iki gigabayt boş yer var.';
const pause = (ms: number) => Bun.sleep(ms);
const sayResult = async (audio?: ArrayBuffer) => {
  setState('speaking');
  if (audio) phones.forEach((phone) => phone.send(audio));
  show({ type: 'transcript', id: `r${Date.now()}`, role: 'vega', source: 'manager', text: RESULT, final: true, at: Date.now() });
};
const voice = () => Bun.file(new URL('../Resources/ask-to-repeat.pcm', import.meta.url)).arrayBuffer();
const reset = () => {
  show({ type: 'pending', item: null });
  show({ type: 'jobs', jobs: [] });
  show({ type: 'sessions', hosts: [] });
  show({ type: 'history', lines: talk });
};
const scenes: Record<string, () => void | Promise<void>> = {
  empty: () => { show({ type: 'jobs', jobs: [] }); show({ type: 'work', cards: [] }); show({ type: 'sessions', hosts: [] }); show({ type: 'history', lines: [] }); },
  talk: () => { reset(); show({ type: 'work', cards: [] }); },
  work: () => { reset(); show({ type: 'work', cards: [card()] }); show({ type: 'sessions', hosts: sessionHosts().slice(1) }); },
  sub: () => { reset(); show({ type: 'work', cards: [subSessions()] }); show({ type: 'sessions', hosts: sessionHosts() }); },
  long: () => { reset(); show({ type: 'work', cards: [card({ title: 'Küçük telefonlarda iki satıra sığmayan ödeme açıklamasını kısalt, satır aralığını aç ve öteki ekranlara da uygula', steps: [...steps, running('s4', 'Bütün ekranların küçük telefon ölçüsündeki görüntülerini tek tek karşılaştırıyor')] })] }); },
  error: () => { reset(); show({ type: 'work', cards: [card({ status: 'error', endedAt: Date.now(), steps: [...steps.slice(0, 2), { id: 's3', text: 'Makineye ulaşılamadı', status: 'error' }] })] }); },
  waiting: () => { reset(); show({ type: 'work', cards: [card({ status: 'waiting', steps: [...steps, { id: 's4', text: 'Onayını bekliyor', status: 'waiting' }] })] }); show({ type: 'pending', item: pending.get('soru')! }); },
  done: () => { reset(); show({ type: 'work', cards: [finished()] }); show({ type: 'history', lines: [...talk, { id: 'k3', role: 'vega', source: 'manager', text: RESULT, final: true, at: Date.now() }] }); },
  sessions: () => show({ type: 'sessions', hosts: sessionHosts() }),
  listening: () => setState('listening'),
  thinking: () => setState('thinking'),
  speaking: async () => sayResult(await voice()),
  hangup: () => setState('asleep'),
  story: async () => {
    reset();
    show({ type: 'work', cards: [] });
    await pause(1200);
    setState('thinking');
    const startedAt = Date.now();
    for (let count = 1; count <= steps.length; count++) {
      show({ type: 'work.card', card: card({ startedAt, steps: steps.slice(0, count).map((step, index) => (index === count - 1 ? { ...step, status: 'running' } : step)) }) });
      await pause(1800);
    }
    show({ type: 'work.card', card: card({ status: 'done', startedAt, endedAt: Date.now(), steps }) });
    await sayResult(await voice());
    await pause(6000);
    setState('listening');
  },
};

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
    const scene = pathname.startsWith('/scene/') && scenes[pathname.slice('/scene/'.length)];
    if (scene) {
      void scene();
      return new Response('ok\n');
    }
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
  websocket: {
    open: (ws) => void phones.add(ws),
    close: (ws) => void phones.delete(ws),
    message: (ws, text) => receive(ws, JSON.parse(String(text))),
  },
});
console.log(link());
