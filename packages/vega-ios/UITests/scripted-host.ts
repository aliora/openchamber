// Plays the computer for the UI tests and prints the link to pair with: bun packages/vega-ios/UITests/scripted-host.ts [port] [folder of files to show]
// GET /scene/<name> shows one of the scenes below on the connected phone.
import type { ServerWebSocket } from 'bun';
import { createCipheriv, randomBytes } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { extname, join } from 'node:path';

type Line = { id: string; role: string; text: string; final: boolean; at: number; source?: string; asks?: string; reply?: { id: string; questions: { question: string; answer: string }[] }; mark?: 'reset'; screen?: string; page?: { html: string; images?: Media[] }; media?: Media[]; napping?: boolean };
type Media = { id: string; kind: string; name: string; mime: string; size: number; width?: number; height?: number; duration?: number };
type Item = {
  id: string; jobId: string; kind: string; title: string; detail: string;
  critical?: boolean; irreversible?: boolean; approvalType?: { kind: string; tool: string; rule: string };
  fields?: { label: string; value: string }[]; today?: { recipients: string[] }; questions?: Question[];
};
type Question = { key: string; title?: string; text: string; options: { value: string; label: string; description?: string }[]; multiple: boolean; custom: boolean; required?: boolean; when?: { key: string; op: string; value: string }[] };
type Step = { id: string; text: string; status: string; steps?: Step[]; hostId?: string; sessionId?: string };
type Card = { id: string; title: string; status: string; startedAt: number; endedAt?: number; steps: Step[]; hostId?: string; sessionId?: string };
type Session = { id: string; title: string; status: string; parentID?: string; step?: string; stepKind?: string; asks?: 'approval' | 'answer'; updatedAt: number };
type Opened = { lines: string[]; pending?: Item; failed?: 'unreachable'; message?: string };
type Diff = { file: string; additions: number; deletions: number; lines: string[]; count: number };
type Row = { id: string; messageId: string; kind: string; text: string; status: 'running' | 'done' | 'error'; seconds?: number; hasOutput?: boolean; diffs?: Diff[]; child?: string; note?: string };
type Part = { type: 'text' | 'failure'; text: string } | { type: 'steps'; count: number; seconds: number; steps?: Row[] } | { type: 'image'; name: string; messageId: string; n: number } | { type: 'stopped' };
type Patch = { keep: number; append?: string; steps?: { count: number; seconds: number; keep: number; steps: Row[] }; parts: Part[] };
type Said = { id: string; role: 'user'; at: number; text: string; files: string[]; images?: { n: number; name: string }[] } | { id: string; role: 'assistant'; at: number; parts: Part[] };
type CatalogRow = Session & { project: string; model: string; engine: string; muted?: boolean; unread?: boolean };
type Named = { id: string; label: string };
type Mode = Named & { detail?: string; isRisky: boolean };
type Queued = { id: string; messageId: string; text: string; files: string[]; isSending: boolean };
type Setup = { engine: string; model: { providerID: string; id: string }; effort?: Named; mode: Mode; account: Named; queue: Queued[] };
type SessionHost = { id: string; label: string; logo?: string; online: boolean; sessions: Session[] };
type Muted = { hostId: string; sessionId: string };
type Notice = { title: string; body: string; data: { kind: string; hostId?: string; sessionId?: string; itemId?: string; canReply?: boolean; story?: string; sha?: string } };
type Chat = { id: string; name: string; lastLine: string; usedAt: number; archived: boolean; empty: boolean; state: string };
type Outgoing =
  | { type: 'chats'; activeId: string; chats: Chat[] }
  | { type: 'chat.notice'; chatId: string; name: string; kind: 'result' | 'approval'; text: string }
  | { type: 'work'; cards: Card[] }
  | { type: 'work.card'; card: Card }
  | { type: 'sessions'; hosts: SessionHost[] }
  | { type: 'sessions.machines'; machines: { id: string; label: string; logo?: string }[] }
  | { type: 'sessions.page'; hostId: string; label: string; online: boolean; readAt: number; revision: string; from: number; total: number; sessions: CatalogRow[] }
  | { type: 'session'; hostId: string; sessionId: string; hostLabel?: string; title?: string; status?: string; pending: Item | null; lines: string[]; failed?: string; message?: string; answer?: { itemId: string; result: string }; project?: string; hasOlder?: boolean; older?: string; messages?: Said[] }
  | { type: 'session.older'; hostId: string; sessionId: string; from: string; ok: boolean; messages?: Said[]; hasOlder?: boolean; older?: string; message?: string }
  | { type: 'session.done'; hostId: string; sessionId: string; action: string; messageId?: string; ok: boolean; message?: string; isQueued?: boolean }
  | ({ type: 'session.live'; hostId: string; sessionId: string; messageId: string; at: number } & Patch)
  | { type: 'session.step'; hostId: string; sessionId: string; messageId: string; stepId: string; part: string; file?: number; from: number; ok: true; text: string; next: number | null; command?: string; path?: string }
  | { type: 'session.image'; hostId: string; sessionId: string; messageId: string; n: number; ok: boolean; item?: Media; message?: string }
  | ({ type: 'session.composer'; hostId: string; sessionId: string } & Setup)
  | { type: 'session.options'; hostId: string; ok: true; engines: typeof engines }
  | { type: 'session.accounts'; hostId: string; engine: string; ok: true; accounts: typeof accounts }
  | { type: 'history'; lines: Line[] }
  | { type: 'jobs'; jobs: typeof jobs }
  | { type: 'pending'; item: Item | null }
  | { type: 'question'; item: Item | null }
  | { type: 'approve.request'; itemId: string }
  | { type: 'state'; state: string; voiceAvailable: boolean; reason: null; files: true; sessionPanel: true; sessions?: boolean; sessionLive?: boolean; sessionCatalog?: boolean; phoneNotices: boolean; nap: Nap | null; napNotes: true; voiceStages?: { hearing: null; speech: { stage: string; note: string } } }
  | { type: 'notices'; settings: typeof noticeSettings; muted: Muted[] }
  | ({ type: 'transcript' } & Line);
type Nap = { since: number; until?: number };
type Incoming = { type: string; waits?: boolean; attachments?: string[]; model?: Setup['model']; effort?: string; permissionMode?: string; accountId?: string; engine?: string; text: string; decision: string; scope?: string; method?: string; answer: string; answers?: Record<string, string | string[]>; files?: string[]; on?: boolean; id?: string; nap?: boolean; startedAt?: number; itemId?: string; directory?: string; isSeparate?: boolean; name?: string; archived?: boolean; hostId?: string; sessionId?: string; messageId?: string; stepId?: string; part?: string; file?: number; from?: number | string; n?: number; settings?: Partial<typeof noticeSettings>; muted?: boolean; title?: string; confirmed?: boolean };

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
const asked = (id: string, title: string, rows: [string, string][], today?: Item['today']): Item => {
  const fields = rows.map(([label, value]) => ({ label, value }));
  return { id, jobId: 'vega', kind: 'permission', title, fields, detail: rows.map((row) => row.join(': ')).join('\n'), critical: true, irreversible: true, today };
};
const pending = new Map<string, Item>([
  ['izin', { id: 'p1', jobId: 'j1', kind: 'permission', title: 'Eski yedekleri sil', detail: 'rm -rf /srv/yedek/2025-eski-yedekler-ve-gecici-dosyalar', critical: true, irreversible: true, approvalType: { kind: 'tool', tool: 'bash', rule: 'delete' } }],
  ['mail', asked('g1', 'Başkasına gönderilsin mi?', [['Hesap', 'Gmail deneme'], ['Kime', 'muhasebe@example.com'], ['Konu', 'Haftalık rapor'], ['Metin', 'Merhaba, haftalık rapor ekte. İki ödeme gecikti, ayrıntısı üçüncü sayfada. İyi çalışmalar.'], ['İşlem', 'Mesaj gönderme']], { recipients: ['muhasebe@example.com'] })],
  ['siparis', asked('g2', 'Ödeme veya sipariş yapılsın mı?', [['Hesap', 'Market deneme'], ['Yer', 'Köşe Market'], ['Tutar', '420 TL'], ['Ürün', 'süt, ekmek, yumurta'], ['İşlem', 'Sipariş verme']])],
  ['soru', { id: 'q1', jobId: 'j1', kind: 'question', title: 'Hangi renk kullanılsın?', detail: 'Turuncu düğme beyaz zeminde daha okunaklı, mavi düğme öteki ekranlarla aynı.' }],
]);

const options = (...labels: (string | [string, string])[]) => labels.map((entry) => (typeof entry === 'string' ? { value: entry, label: entry } : { value: entry[0], label: entry[0], description: entry[1] }));
const own = (id: string, title: string, detail: string, choices: Question['options'], multiple = false): Item => ({ id, jobId: 'vega', kind: 'form', title, detail, questions: [{ key: 'answer', text: title, options: choices, multiple, custom: true }] });
const questions = new Map<string, Item>([
  ['yes-no', own('own1', 'Bugün için kısa bir hatırlatma maili hazırlayayım mı?', 'Salı günkü maile henüz cevap gelmemiş.', options('Evet, hazırla', 'Hayır'))],
  ['choice', own('own2', 'Raporu ne zaman göndereyim?', '', options(['Şimdi', 'Taslak hazır, hemen gider'], ['Yarın sabah', 'Saat dokuzda'], ['Pazartesi', 'Haftalık toplantıdan önce']))],
  ['open-question', own('own3', 'Orada ne yapmamı istersin?', '', [])],
]);
const form: Item = {
  id: 'form1', jobId: 'j1', kind: 'form', title: 'Hangi renk kullanılsın?', detail: '',
  questions: [
    { key: 'color', title: 'Renk', text: 'Hangi renk kullanılsın?', options: options(['Turuncu', 'Beyaz zeminde daha okunaklı'], ['Mavi', 'Öteki ekranlarla aynı']), multiple: false, custom: true, required: true },
    { key: 'pages', title: 'Kapsam', text: 'Hangi ekranlara uygulansın?', options: options('Ödeme', 'Rapor', 'Ayarlar'), multiple: true, custom: false },
    { key: 'dark', text: 'Koyu temada da mavi mi olsun?', options: options('Evet', 'Hayır'), multiple: false, custom: false, when: [{ key: 'color', op: 'eq', value: 'Mavi' }] },
  ],
};
const askOwn = (name: string) => {
  const item = questions.get(name)!;
  reset();
  show({ type: 'work', cards: [] });
  show({ type: 'transcript', id: `line-${item.id}`, role: 'vega', text: item.title, final: true, at: Date.now(), source: 'brain', asks: item.id });
  show({ type: 'question', item });
};

// The files of the folder by name; a name like `photo.1200x900.jpg` or `clip.720x1280.6s.mp4` carries the measures.
type Kind = [kind: string, mime: string];
const KINDS = new Map<string, Kind>(Object.entries({
  '.png': ['image', 'image/png'], '.jpg': ['image', 'image/jpeg'], '.gif': ['image', 'image/gif'], '.mp4': ['video', 'video/mp4'],
  '.mp3': ['audio', 'audio/mpeg'], '.pdf': ['file', 'application/pdf'], '.csv': ['file', 'text/csv'], '.txt': ['file', 'text/plain'],
} satisfies { [extension: string]: Kind }));
const folder = process.argv[3];
const files = new Map((folder ? readdirSync(folder) : []).filter((name) => KINDS.has(extname(name))).sort().map((name) => {
  const [kind, mime] = KINDS.get(extname(name))!;
  const [, width, height] = name.match(/\.(\d+)x(\d+)\./) ?? [];
  const duration = name.match(/\.(\d+)s\./)?.[1];
  const item: Media = { id: `f-${name}`, kind, name, mime, size: Bun.file(join(folder, name)).size, ...(width && { width: Number(width), height: Number(height) }), ...(duration && { duration: Number(duration) }) };
  return [item.id, { item, path: join(folder, name) }];
}));
const uploads = new Map<string, { item: Media; body: Buffer }>();
const mediaOf = (kind: string) => [...files.values()].map(({ item }) => item).filter((item) => item.kind === kind);
const showMedia = (text: string, media: Media[]) => show({ type: 'transcript', id: `m${Date.now()}`, role: 'vega', source: 'manager', text, media, final: true, at: Date.now() });
const RICH = [
  '# Ödeme ekranı', 'Üç şey **değişti**, ayrıntı [burada](https://example.com):', '- Açıklama kısaldı\n- Satır aralığı açıldı\n  - küçük telefonda 6 pt\n1. Önce ölçtüm\n2. Sonra düzelttim',
  '> Metin iki satıra sığmıyordu.', '```swift\nstruct Odeme: View {\n    let tutar: Decimal // uzun bir satır yana kayar, ekranı genişletmez\n}\n```',
  '| Ekran | Önce | Sonra |\n|---|---:|---:|\n| Ödeme | 3 satır | 2 satır |\n| Rapor | 5 satır | 4 satır |',
].join('\n\n');

const serveMedia = async (request: Request, id: string) => {
  if (request.method === 'POST') {
    // SAFETY: only the UI tests' own app posts here, and it always sends a name and a size.
    const { name, size } = await request.json() as { name: string; size: number };
    const [kind, mime] = KINDS.get(extname(name).toLowerCase()) ?? ['file', 'application/octet-stream'];
    const item: Media = { id: `u${uploads.size + 1}`, kind, name, mime, size };
    uploads.set(item.id, { item, body: Buffer.alloc(0) });
    return Response.json({ id: item.id, offset: 0 });
  }
  const upload = uploads.get(id);
  if (request.method === 'PUT') {
    if (!upload) return Response.json({ error: 'gone', code: 'gone' }, { status: 410 });
    upload.body = Buffer.concat([upload.body, Buffer.from(await request.arrayBuffer())]);
    const offset = upload.body.length;
    return Response.json({ id, offset, ...(offset === upload.item.size && { item: upload.item }) });
  }
  const path = files.get(id)?.path;
  if (!upload && !(path && existsSync(path))) return Response.json({ error: 'gone', code: 'gone' }, { status: 410 });
  return ranged(request, upload?.body ?? Buffer.from(await Bun.file(path!).arrayBuffer()));
};
const ranged = (request: Request, body: Buffer) => {
  const [, from, to] = request.headers.get('range')?.match(/bytes=(\d+)-(\d*)/) ?? [];
  if (from === undefined) return new Response(body);
  const end = Math.min(to ? Number(to) : Infinity, body.length - 1);
  if (Number(from) > end) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${body.length}` } });
  return new Response(body.subarray(Number(from), end + 1), { status: 206, headers: { etag: `"${body.length}"`, 'content-range': `bytes ${from}-${end}/${body.length}` } });
};

// Videos that wait for the owner's word. Off until a scene asks for it, as most computers have none.
type Review = { story: string; title: string; sha: string; has_video: boolean; seconds: number; bytes: number; arrived_at: number; turn: number; note: string; renewed: boolean; undoable: boolean; at: number; question?: 'publish'; publish_at?: number; session?: Muted & { title?: string; hostLabel?: string }; group: 'waiting' | 'approved' | 'fix' | 'trash' };
let reviews: Review[] | null = null;
const STORIES = { hostId: 'a', sessionId: 'ses_video', title: 'Hikâye Shorts', hostLabel: LABEL };
const review = (story: string, title: string, over: Partial<Review> = {}): Review => ({
  story, title, sha: story.padEnd(64, '0').replace(/[^0-9a-f]/g, 'a'), has_video: true, seconds: mediaOf('video')[0]?.duration ?? 6, bytes: mediaOf('video')[0]?.size ?? 0,
  arrived_at: Date.now() / 1000 - 600, turn: 1, note: '', renewed: false, undoable: false, at: 0, group: 'waiting', session: STORIES, ...over,
});
const reviewBoard = (cards: Review[]) => {
  const of = (group: Review['group']) => cards.filter((card) => card.group === group);
  return Response.json({ waiting: of('waiting'), approved: of('approved'), fix: of('fix'), trash: of('trash'), uploads: [], stuck: [], note_limit: 1000 });
};
const serveReviews = async (request: Request, [story, sha]: string[]) => {
  if (!reviews) return Response.json({ error: 'off', code: 'off' }, { status: 404 });
  if (!story) return reviewBoard(reviews);
  if (request.method === 'POST') {
    // SAFETY: only the UI tests' own app posts here, with these fields.
    const order = await request.json() as { story: string; sha: string; turn: number; decision: 'approve' | 'fix' | 'trash' | 'undo'; note: string; question?: 'publish' };
    const card = reviews.find((known) => known.story === order.story);
    if (!card || card.sha !== order.sha || card.turn !== order.turn) return Response.json({ error: 'Bu video değişti, listeye yeniden bak.', code: 'changed' }, { status: 409 });
    // An approval that did not answer the question of the card leaves it waiting.
    if (order.decision === 'approve' && order.question !== card.question) {
      card.turn += 1;
      return reviewBoard(reviews);
    }
    const group = ({ approve: 'approved', fix: 'fix', trash: 'trash', undo: 'waiting' } as const)[order.decision];
    Object.assign(card, { group, turn: card.turn + 1, note: order.decision === 'fix' ? order.note : '', undoable: group !== 'waiting', at: Date.now() / 1000 });
    // The computer tells the session, as the owner's message.
    const words = { approve: `${order.question ? 'Yayınla' : 'Onayla'} (${card.story}).`, fix: `Düzelt (${card.story}): ${order.note}`, trash: `Çöpe at (${card.story}).`, undo: `Karar geri alındı (${card.story}): video yeniden onay bekliyor.` }[order.decision];
    if (card.session && hosts.some(({ id, online }) => online && id === card.session?.hostId)) void writeTo(card.session.sessionId, `r${card.story}${card.turn}`, `${words}\n\nKarar onay servisinde kayıtlı.`);
    return reviewBoard(reviews);
  }
  const path = files.get(mediaOf('video')[0]?.id ?? '')?.path;
  if (!path || !reviews.some((card) => card.story === story && card.sha === sha)) return Response.json({ error: 'gone', code: 'gone' }, { status: 404 });
  return ranged(request, Buffer.from(await Bun.file(path).arrayBuffer()));
};

const phones = new Set<ServerWebSocket>();
const show = (body: Outgoing) => phones.forEach((phone) => phone.send(JSON.stringify(body)));
let voiceState = 'asleep';
// An older computer shows a session only in the panel.
let hasChats = true;
let nap: Nap | null = null;
const NAP_NOTES = ['Yarın dişçiyi arayayım', 'Süt ve ekmek bitmiş', 'Uyan', 'Hafta sonu hava nasıl acaba?', 'Bisikletin lastiğini şişir', 'Kargo geldi mi?', 'Çiçekleri de sulamak lazım', 'Akşam sekizde film var'];
let napNoteIds: string[] = [];
// Off until a scene asks for it, as a computer before new sessions does not know it.
let canCreate = false;
// Off until a scene asks for it, as an older computer sends no notices.
let phoneNotices = false;
let pushKey = '';
let noticeSettings = { asks: true, finished: true, failed: true, undelivered: true, accounts: true, scheduled: true, hostOffline: true, atComputer: true, scheduledStarted: false };
let mutedSessions: Muted[] = [];
const stateMessage = (name: string): Outgoing => {
  voiceState = name;
  return { type: 'state', state: name, voiceAvailable: true, reason: null, files: true, sessionPanel: true, sessions: hasChats || undefined, sessionLive: hasChats || undefined, sessionCatalog: hasChats || undefined, sessionCreate: canCreate || undefined, phoneNotices, nap, napNotes: true, voiceStages: voiceNote ? { hearing: null, speech: { stage: 'google', note: voiceNote } } : undefined };
};
const showNotices = () => show({ type: 'notices', settings: noticeSettings, muted: mutedSessions });
/** Which service speaks instead of the first choice, once a scene asks for it. */
let voiceNote: string | undefined;
const setState = (name: string) => show(stateMessage(name));
const setNap = (next: Nap | null) => {
  nap = next;
  setState(voiceState);
};
const done = (id: string, text: string): Step => ({ id, text, status: 'done' });
const running = (id: string, text: string, steps?: Step[]): Step => ({ id, text, status: 'running', ...(steps && { steps }) });
const steps = [done('s1', "Pi5'e bağlanıyor"), done('s2', 'Yedek kayıtlarını okuyor'), done('s3', 'Boş alanı ölçüyor')];
const card = (change: Partial<Card> = {}): Card => ({ id: 'w1', title: 'Pi5 yedeğini kontrol et', status: 'running', startedAt: Date.now() - 23_000, steps: [...steps.slice(0, 2), running('s3', 'Boş alanı ölçüyor')], ...change });
const finished = () => card({ status: 'done', startedAt: Date.now() - 54_000, endedAt: Date.now(), steps });
const subSessions = () => card({
  title: 'Ödeme ekranını düzelt', steps: [
    done('s1', 'Projeyi inceliyor'),
    { ...running('s2', 'Tasarım yardımcısı', [done('s2a', 'Ekranı okuyor'), running('s2b', 'Satır aralığını düzenliyor')]), hostId: 'a', sessionId: 'ses_1a' },
    running('s3', 'Test yardımcısı', [running('s3a', 'Testleri çalıştırıyor')]),
  ],
});
// The pictures the owner chose in OpenChamber; a computer from before the chats does not send them.
const LOGOS = new Map([['a', 'icon:laptop'], ['b', 'icon:board'], ['c', 'icon:computer']]);
const logoOf = (id: string) => (hasChats ? LOGOS.get(id) : undefined);
const sessionHosts = (): SessionHost[] => [
  { id: 'a', label: LABEL, logo: logoOf('a'), online: true, sessions: [
    { id: 'ses_1', title: 'Ödeme ekranı düzeni', status: 'running', step: 'Testleri çalıştırıyor', stepKind: 'command', updatedAt: Date.now() },
    { id: 'ses_1a', title: 'Tasarım yardımcısı', status: 'running', parentID: 'ses_1', step: 'Satır aralığını düzenliyor', updatedAt: Date.now() },
    { id: 'ses_1b', title: 'Test yardımcısı', status: 'done', parentID: 'ses_1', updatedAt: Date.now() },
    { id: 'ses_2', title: 'Haftalık rapor', status: 'waiting', step: 'Onayını bekliyor', asks: 'approval', updatedAt: Date.now() },
    { id: 'ses_3', title: 'Sunucu günlükleri', status: 'error', updatedAt: Date.now() },
    { id: 'ses_4', title: 'Rapor şablonu', status: 'done', updatedAt: Date.now() },
  ] },
  { id: 'b', label: 'Ev sunucusu', logo: logoOf('b'), online: true, sessions: [] },
  { id: 'c', label: 'Oyun bilgisayarı', logo: logoOf('c'), online: false, sessions: [] },
];
// The sessions that open on the phone; one that is not here has only its last words.
const opened = new Map<string, Opened>();
let hosts: SessionHost[] = [];
const showSessions = (next: SessionHost[]) => {
  hosts = next;
  show({ type: 'sessions', hosts });
  showCatalog();
};
// Every session of every machine, told only while the phone looks at the list.
const OLDER = ['Kargo takibi', 'Fatura şablonu', 'Yazı tipi denemesi', 'Arama dizini', 'Giriş ekranı', 'Yedek denetimi'];
const MODELS = ['Opus', 'Sonnet', 'GPT'];
let olderCount = OLDER.length;
let olderOfFirst = 3;
let isCatalogWatched = false;
let catalogRevision = 0;
const changed = new Map<string, Partial<CatalogRow>>();
const goneSessions = new Set<string>();
const catalogRow = (row: Session, index: number): CatalogRow => ({ ...row, project: ['magaza', 'depo-otomasyonu'][index % 2], model: MODELS[index % 3], engine: 'claude', ...changed.get(row.id) });
const olderRows = (count: number, prefix: string, age: number) => Array.from({ length: count }, (_, index): Session => ({ id: `${prefix}_${index}`, title: `${OLDER[index % OLDER.length]}${index < OLDER.length ? '' : ` ${index}`}`, status: 'done', updatedAt: Date.now() - age - (index + 1) * 5_400_000 }));
const showCatalog = () => {
  if (!isCatalogWatched) return;
  const older = new Map([['a', olderRows(olderOfFirst, 'old', 0)], ['b', olderRows(olderCount, 'home', 60_000)], ['c', olderRows(2, 'game', 120_000)]]);
  const all = hosts.length ? hosts : sessionHosts().map((host) => ({ ...host, sessions: [] }));
  show({ type: 'sessions.machines', machines: all.map(({ id, label, logo }) => ({ id, label, logo })) });
  const revision = `r${++catalogRevision}`;
  for (const { id: hostId, label, online, sessions } of all) {
    const rows = [...sessions, ...(older.get(hostId) ?? [])].filter(({ id, parentID = '' }) => !goneSessions.has(id) && !goneSessions.has(parentID)).map(catalogRow);
    const readAt = online ? Date.now() : new Date().setHours(0, 10);
    for (let from = 0; from === 0 || from < rows.length; from += 200) show({ type: 'sessions.page', hostId, label, online, readAt, revision, from, total: rows.length, sessions: rows.slice(from, from + 200) });
  }
};
const changeSession = ({ type, sessionId = '', title, muted, confirmed }: Incoming) => {
  if (type === 'session.delete' && !confirmed) return false;
  if (type === 'session.archive' || type === 'session.delete') goneSessions.add(sessionId);
  else changed.set(sessionId, { ...changed.get(sessionId), ...(type === 'session.rename' ? { title } : type === 'session.mute' ? { muted } : { unread: true }) });
  showCatalog();
  return true;
};
const waitsFor = (items: Item[], others: Session[] = []) => {
  reset();
  opened.clear();
  show({ type: 'work', cards: [] });
  const waiting = items.map((item, index): Session => ({ id: `wait_${index}`, title: ['Ödeme ekranı düzeni', 'Eski yedekler'][index], status: 'waiting', step: item.kind === 'permission' ? 'İznini bekliyor' : 'Cevabını bekliyor', asks: hasChats ? (item.kind === 'permission' ? 'approval' : 'answer') : undefined, updatedAt: Date.now() }));
  waiting.forEach(({ id }, index) => opened.set(id, { lines: ['Ekranı küçük telefonda ölçtüm.', 'Düğme iki renkte de okunuyor, seçimi sana bırakıyorum.'], pending: items[index] }));
  showSessions([{ ...sessionHosts()[0], sessions: [...waiting, ...others] }, ...sessionHosts().slice(1)]);
};
const sessionMessage = (hostId: string, sessionId: string, answer?: { itemId: string; result: string }, chat?: { project: string; hasOlder: boolean; older?: string; messages: Said[] }): Outgoing => {
  const host = hosts.find(({ id }) => id === hostId);
  const row = host?.sessions.find(({ id }) => id === sessionId);
  const { pending: item = null, ...rest } = opened.get(sessionId) ?? { lines: ['Üç dosya değişti, testlerin hepsi geçti.'] };
  return { type: 'session', hostId, sessionId, hostLabel: host?.label, title: row?.title, status: row?.status, pending: item, ...rest, answer, ...chat };
};
// What was said in the sessions opened as a chat. Text `kop` is taken and then the line drops before the phone hears of it.
const sessionTalk = new Map<string, Said[]>();
let watched: Muted | null = null;
let isLineCut = false;
// How long a session's messages take, as over a slow network.
let watchDelay = 0;
const DIFF = [' struct Odeme: View {', '-    let aciklama = "Ödemeniz alındıktan sonra siparişiniz hazırlanmaya başlar"', '+    let aciklama = "Ödemeden sonra hazırlanır"', '+    let satirAraligi: CGFloat = 6 // küçük telefonda iki satıra sığan en geniş aralık bu'];
const diffLines = Array.from({ length: 120 }, (_, index) => DIFF[index] ?? `${index % 9 ? ' ' : '+'}    satir(${index + 1})`);
const OUTPUT = Array.from({ length: 4000 }, (_, index) => `✓ ödeme ekranı ${index + 1}. ölçüde iki satıra sığıyor`).join('\n');
const PAGE = 60_000;
const rowOf = (messageId: string, index: number, text: string, change: Partial<Row> = {}): Row => ({ id: `${messageId}-${index}`, messageId, kind: 'other', text, status: 'done', seconds: 4, ...change });
const didIn = (messageId: string): Row[] => [
  ...Array.from({ length: 8 }, (_, index) => rowOf(messageId, index, `${index + 1}. ekranı okudu`)),
  rowOf(messageId, 8, 'Testleri çalıştırdı', { hasOutput: true, seconds: 21 }),
  rowOf(messageId, 9, 'OdemeEkrani.swift dosyasını düzenledi', { diffs: [{ file: 'OdemeEkrani.swift', additions: 15, deletions: 1, lines: diffLines.slice(0, 12), count: diffLines.length }] }),
  rowOf(messageId, 10, 'Tasarım yardımcısı', { child: 'ses_1a', note: 'Satır aralığını düzenliyor', seconds: 9 }),
  rowOf(messageId, 11, 'Eski dosyayı okuyamadı', { status: 'error', seconds: 0 }),
];
const saidIn = (sessionId: string) => {
  const messages = sessionTalk.get(sessionId) ?? (sessionId === 'ses_1a' ? [
    { id: 'a1', role: 'user', at: Date.now() - 90_000, text: 'Satır aralığını küçük telefona göre seç', files: [] },
    { id: 'a2', role: 'assistant', at: Date.now() - 80_000, parts: [{ type: 'text', text: 'Altı puntoda karar kıldım.' }] },
  ] : [
    { id: 'm1', role: 'user', at: Date.now() - 400_000, text: 'Ödeme ekranını küçük telefonda da düzelt', files: ['ekran.png'], images: [{ n: 0, name: 'ekran.png' }] },
    { id: 'm2', role: 'assistant', at: Date.now() - 390_000, parts: [{ type: 'steps', count: 12, seconds: 48, steps: didIn('m2') }, { type: 'text', text: RICH }] },
    { id: 'm3', role: 'user', at: Date.now() - 60_000, text: 'Testleri de çalıştır', files: [] },
    { id: 'm4', role: 'assistant', at: Date.now() - 50_000, parts: [{ type: 'steps', count: 3, seconds: 9, steps: didIn('m4').slice(8, 11) }, { type: 'text', text: 'Üç dosya değişti, testlerin hepsi geçti.' }, { type: 'image', name: 'sonuc.png', messageId: 'm4', n: 0 }] },
  ]);
  sessionTalk.set(sessionId, messages);
  return messages;
};
// As a computer tells a history: its last messages, and from a place the ones before it.
const WINDOW = 30;
const before = (sessionId: string, end: number) => {
  const start = Math.max(0, end - WINDOW);
  return { messages: saidIn(sessionId).slice(start, end), hasOlder: start > 0, ...(start && { older: String(start) }) };
};
// A short one says that there is more without telling where, as an older computer does.
const endOf = (sessionId: string) => {
  const { length } = saidIn(sessionId);
  return length > WINDOW ? before(sessionId, length) : { messages: saidIn(sessionId), hasOlder: true };
};
// How many more answers with older messages fail.
let olderFailures = 0;
const thousand = (): Said[] => Array.from({ length: 1000 }, (_, index) => {
  const [id, at, name] = [`t${index + 1}`, Date.now() - (1000 - index) * 60_000, `Mesaj ${index + 1}.`];
  if (index % 2 === 0) return { id, role: 'user', at, text: `${name} ${'Bunu da düzelt. '.repeat(index % 5)}`.trim(), files: [] };
  const parts: Part[] = [{ type: 'text', text: index % 10 === 1 ? `${name}\n\n${RICH}` : `${name} ${'Uzun bir cevap. '.repeat(index % 9)}`.trim() }];
  if (index % 4 === 1) parts.unshift({ type: 'steps', count: 12, seconds: 48, steps: didIn(id) });
  if (index % 20 === 3) parts.push({ type: 'image', name: 'sonuc.png', messageId: id, n: 0 });
  return { id, role: 'assistant', at, parts };
});
// What a session is written with. The computer tells it only after the scene `composer`, as one before it does not know it.
const modes: Mode[] = [
  { id: 'default', label: 'Her adımda sor', detail: 'Dosya ve komut için izin ister.', isRisky: false },
  { id: 'acceptEdits', label: 'Dosyaları sormadan düzenle', detail: 'Komutlar için izin ister.', isRisky: false },
  { id: 'bypassPermissions', label: 'Sormadan çalış', detail: 'Hiçbir adımda izin istemez.', isRisky: true },
];
const efforts: Named[] = [{ id: 'low', label: 'Düşük' }, { id: 'medium', label: 'Orta' }, { id: 'high', label: 'Yüksek' }];
const engines = [
  { id: 'claude', label: 'Claude Code', state: 'ready', defaultMode: 'default', modes, models: [{ id: 'opus', providerID: 'claude', name: 'Opus', efforts }, { id: 'haiku', providerID: 'claude', name: 'Haiku', efforts: [] }] },
  { id: 'codex', label: 'Codex', state: 'signed-out', defaultMode: 'default', modes: modes.slice(0, 1), models: [{ id: 'gpt', providerID: 'codex', name: 'GPT', efforts }] },
];
const accounts = [{ id: 'is', label: 'İş', isDefault: true, isSignedIn: true }, { id: 'ev', label: 'Ev', isDefault: false, isSignedIn: true }, { id: 'eski', label: 'Eski', isDefault: false, isSignedIn: false }];
let hasComposer = false;
const projects = [{ path: '/iş/magaza', label: 'magaza' }, { path: '/iş/depo-otomasyonu', label: 'depo-otomasyonu' }];
const made = new Set<string>();
const setups = new Map<string, Setup>();
const setupOf = (sessionId: string) => {
  const setup = setups.get(sessionId) ?? { engine: 'claude', model: { providerID: 'claude', id: 'opus' }, effort: efforts[1], mode: modes[0], account: accounts[0], queue: [] };
  setups.set(sessionId, setup);
  return setup;
};
const showSetup = () => {
  if (watched && hasComposer) show({ type: 'session.composer', ...watched, ...setupOf(watched.sessionId) });
};
const choose = (sessionId: string, { model, effort, permissionMode, accountId, method }: Incoming) => {
  const mode = modes.find(({ id }) => id === permissionMode);
  if (mode?.isRisky && method !== 'faceid') return 'Bu izin Face ID ister.';
  const setup = setupOf(sessionId);
  Object.assign(setup, model && { model }, effort && { effort: efforts.find(({ id }) => id === effort) }, mode && { mode }, accountId && { account: accounts.find(({ id }) => id === accountId) });
  if (model?.id === 'haiku') setup.effort = undefined;
  showSetup();
};
const isBusy = (sessionId: string) => hosts.some(({ sessions }) => sessions.some(({ id, status }) => id === sessionId && status === 'running'));
/** Opens a session on the asked machine after a moment, in which a second tap would arrive. */
const createSession = async ({ hostId = '', sessionId = '', directory, ...asked }: Incoming, send: (message: Outgoing) => void) => {
  const done = { type: 'session.done', hostId, sessionId, action: 'create' };
  if (asked.accountId === 'eski') return send({ ...done, ok: false, message: 'Claude · Eski hesabı oturum açmamış; önce o makinede giriş yap.' });
  await Bun.sleep(1500);
  const problem = choose(sessionId, asked);
  if (problem) return send({ ...done, ok: false, message: problem });
  made.add(sessionId);
  sessionTalk.set(sessionId, []);
  const row: Session = { id: sessionId, title: `Yeni oturum ${made.size}`, status: 'done', updatedAt: Date.now() };
  showSessions(hosts.map((host) => (host.id === hostId ? { ...host, sessions: [row, ...host.sessions.filter(({ id }) => id !== sessionId)] } : host)));
  send({ ...done, ok: true });
};
const endTurn = async (sessionId: string) => {
  setStatus(sessionId, 'done');
  for (let next = setupOf(sessionId).queue.shift(); next; next = setupOf(sessionId).queue.shift()) {
    showSetup();
    await writeTo(sessionId, next.messageId, next.text, next.files);
  }
};
const showWatched = () => {
  if (watched) show(sessionMessage(watched.hostId, watched.sessionId, undefined, opened.get(watched.sessionId)?.failed ? undefined : { project: 'magaza', ...endOf(watched.sessionId) }));
};
const setStatus = (sessionId: string, status: string) => {
  showSessions(hosts.map((host) => ({ ...host, sessions: host.sessions.map((row) => (row.id === sessionId ? { ...row, status, step: undefined, updatedAt: Date.now() } : row)) })));
  showWatched();
};
/** An answer told while it is written, as a computer with `sessionLive` does. */
const stream = async (sessionId: string, id: string) => {
  const messages = saidIn(sessionId);
  const parts: Part[] = [];
  const answer = { id, role: 'assistant' as const, at: Date.now(), parts };
  messages.push(answer);
  const tell = (parts: Part[], patch: Patch) => {
    answer.parts = parts;
    if (watched?.sessionId === sessionId) show({ type: 'session.live', ...watched, messageId: id, at: answer.at, ...patch });
  };
  const at = (count: number, steps: Row[]): Part & { type: 'steps' } => ({ type: 'steps', count, seconds: count * 2, steps });
  const test = rowOf(id, 0, 'Testleri çalıştırıyor', { status: 'running', seconds: undefined, hasOutput: true });
  tell([at(1, [test])], { keep: 0, parts: [at(1, [test])] });
  await pause(3000);
  const rows = [{ ...test, status: 'done' as const, seconds: 3 }, rowOf(id, 1, 'Tasarım yardımcısı', { status: 'running', child: 'ses_1a', note: 'Satır aralığını düzenliyor' })];
  tell([at(2, rows)], { keep: 1, steps: { count: 2, seconds: 4, keep: 0, steps: rows }, parts: [] });
  await pause(3000);
  const done = at(2, rows.map((row) => ({ ...row, status: 'done' as const })));
  tell([done, { type: 'text', text: 'Akan cevap:' }], { keep: 1, steps: { count: 2, seconds: 4, keep: 0, steps: done.steps ?? [] }, parts: [{ type: 'text', text: 'Akan cevap:' }] });
  let text = 'Akan cevap:';
  for (let word = 1; word <= 80; word += 1) {
    await pause(100);
    text += ` kelime${word}`;
    tell([done, { type: 'text', text }], { keep: 2, append: ` kelime${word}`, parts: [] });
  }
};
const writeTo = async (sessionId: string, id: string, text: string, files: string[] = []) => {
  const messages = saidIn(sessionId);
  if (messages.some((message) => message.id === id)) return;
  messages.push({ id, role: 'user', at: Date.now(), text, files });
  setStatus(sessionId, 'running');
  if (text === 'uzun') return;
  if (text === 'akan') {
    await stream(sessionId, `${id}a`);
    return setStatus(sessionId, 'done');
  }
  await Bun.sleep(2500);
  messages.push({ id: `${id}a`, role: 'assistant', at: Date.now(), parts: [{ type: 'steps', count: 2, seconds: 3 }, { type: 'text', text: `Tamam: ${text.split('\n')[0]}` }] });
  setStatus(sessionId, 'done');
};
const showReviews = (next: Review[], others: Session[] = []) => {
  reviews = next;
  sessionTalk.set(STORIES.sessionId, [
    { id: 'v1', role: 'user', at: Date.now() - 95_000_000, text: 'Kayık hikâyesini de hazırla', files: [] },
    { id: 'v2', role: 'assistant', at: Date.now() - 94_000_000, parts: [{ type: 'text', text: 'Kayık videosu hazır, onayına gönderdim.' }] },
    { id: 'v3', role: 'user', at: Date.now() - 90_000_000, text: 'Onayla (kayik).\n\nKarar onay servisinde kayıtlı.', files: [] },
    { id: 'v4', role: 'assistant', at: Date.now() - 700_000, parts: [{ type: 'steps', count: 6, seconds: 95 }, { type: 'text', text: 'Yükleme sıraya girdi. Fener videosu da bitti, onayına gönderdim.' }] },
  ]);
  showSessions([{ ...sessionHosts()[0], sessions: [{ id: STORIES.sessionId, title: STORIES.title, status: 'done', updatedAt: Date.now() - 600_000 }, ...others] }, ...sessionHosts().slice(1)]);
  phones.forEach((phone) => phone.close());
};
const settle = (sessionId: string) => {
  const session = opened.get(sessionId);
  if (session) session.pending = undefined;
  showSessions(hosts.map((host) => ({ ...host, sessions: host.sessions.map((row) => (row.id === sessionId ? { ...row, status: 'running', step: 'Cevabınla sürdürüyor', updatedAt: Date.now() } : row)) })));
};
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
const speakLong = async () => {
  const sentence = await voice();
  for (let count = 0; count < 8; count += 1) phones.forEach((phone) => phone.send(sentence));
};
const reset = () => {
  show({ type: 'pending', item: null });
  show({ type: 'question', item: null });
  show({ type: 'jobs', jobs: [] });
  show({ type: 'sessions', hosts: [] });
  show({ type: 'history', lines: talk });
};
/** Shows the owner's face, or a stranger's, to the simulator whose id is in `VEGA_SIMULATOR`. */
const simulate = async (...args: string[]) => {
  if (process.env.VEGA_SIMULATOR) await Bun.$`xcrun simctl spawn ${process.env.VEGA_SIMULATOR} notifyutil ${args}`.quiet();
};
const enrollFace = async () => {
  await simulate('-s', 'com.apple.BiometricKit.enrollmentChanged', '1');
  await simulate('-p', 'com.apple.BiometricKit.enrollmentChanged');
};
const face = (result: 'match' | 'nomatch') => simulate('-p', `com.apple.BiometricKit_Sim.pearl.${result}`);
// The computer has chats only after the scene `chats`; before it, it is one that does not know them.
let activeChat = '';
const chats = new Map<string, Chat & { lines: Line[] }>();
const said = (id: string, name: string, ago: number, texts: string[], change: Partial<Chat> = {}) => {
  const usedAt = Date.now() - ago;
  const lines = texts.map((text, index): Line => ({ id: `${id}-${index}`, role: index % 2 ? 'vega' : 'user', source: 'manager', text, final: true, at: usedAt - (texts.length - index) * 1000 }));
  chats.set(id, { id, name, lastLine: texts.at(-1) ?? '', usedAt, archived: false, empty: !texts.length, state: 'idle', ...change, lines });
};
const chatList = (): Outgoing => ({ type: 'chats', activeId: activeChat, chats: [...chats.values()].sort((a, b) => b.usedAt - a.usedAt).map(({ lines: _lines, ...chat }) => chat) });
const enterChat = (id: string) => {
  activeChat = id;
  show(chatList());
  show({ type: 'history', lines: chats.get(id)?.lines ?? [] });
  show({ type: 'work', cards: [] });
  show({ type: 'jobs', jobs: [] });
  show({ type: 'pending', item: chats.get(id)?.state === 'waiting' ? pending.get('izin')! : null });
};
const notice = (id: string, kind: 'result' | 'approval', text: string) => show({ type: 'chat.notice', chatId: id, name: chats.get(id)?.name ?? '', kind, text });
const changeChat = ({ type, id = '', name = '', archived = true }: Incoming) => {
  const chat = chats.get(id);
  switch (type) {
    case 'chat.new': {
      const next = `c${chats.size + 1}`;
      said(next, 'Yeni sohbet', 0, []);
      return enterChat(next);
    }
    case 'chat.open':
      if (chat) chat.archived = false;
      return enterChat(id);
    case 'chat.reset':
      chats.get(activeChat)?.lines.push({ id: `reset${Date.now()}`, role: 'narrator', text: 'Bağlam sıfırlandı', mark: 'reset', final: true, at: Date.now() });
      return enterChat(activeChat);
    case 'chat.rename':
      if (chat) chat.name = name;
      return show(chatList());
    case 'chat.archive':
      if (chat) chat.archived = archived;
      return show(chatList());
  }
};
/** Hands a sealed notice to the simulator in Apple's place. `simctl push` starts no service extension, so the words come opened. */
const notify = async (notice: Notice) => {
  const device = process.env.VEGA_SIMULATOR;
  // Apple can take a while to give a freshly installed app its address.
  for (let i = 0; device && !pushKey && i < 80; i += 1) await Bun.sleep(250);
  if (!device || !pushKey) return console.error('no simulator or no registered phone');
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(pushKey, 'base64'), nonce);
  const sealed = Buffer.concat([nonce, cipher.update(JSON.stringify(notice)), cipher.final(), cipher.getAuthTag()]);
  const payload = { aps: { alert: { title: notice.title, body: notice.body }, sound: 'default', category: notice.data.kind }, enc: `v1.${sealed.toString('base64')}` };
  await Bun.spawn(['xcrun', 'simctl', 'push', device, 'com.agft.openchamber', '-'], { stdin: Buffer.from(JSON.stringify(payload)) }).exited;
};
// An answered request never comes back, so every showing is a new one.
let mailId = '';
const scenes = {
  empty: () => { show({ type: 'jobs', jobs: [] }); show({ type: 'work', cards: [] }); show({ type: 'sessions', hosts: [] }); show({ type: 'history', lines: [] }); },
  talk: () => { reset(); show({ type: 'work', cards: [] }); },
  work: () => { reset(); show({ type: 'work', cards: [card()] }); show({ type: 'sessions', hosts: sessionHosts().slice(1) }); },
  sub: () => { reset(); show({ type: 'work', cards: [subSessions()] }); showSessions(sessionHosts()); },
  subCard: () => { reset(); showSessions(sessionHosts()); show({ type: 'work', cards: [card({ title: 'Ödeme ekranı düzeni', hostId: 'a', sessionId: 'ses_1' })] }); },
  longWork: () => { reset(); show({ type: 'work', cards: [card({ title: 'Küçük telefonlarda iki satıra sığmayan ödeme açıklamasını kısalt, satır aralığını aç ve öteki ekranlara da uygula', steps: [...steps, running('s4', 'Bütün ekranların küçük telefon ölçüsündeki görüntülerini tek tek karşılaştırıyor')] })] }); },
  error: () => { reset(); show({ type: 'work', cards: [card({ status: 'error', endedAt: Date.now(), steps: [...steps.slice(0, 2), { id: 's3', text: 'Makineye ulaşılamadı', status: 'error' }] })] }); },
  yesNo: () => askOwn('yes-no'),
  choice: () => askOwn('choice'),
  openQuestion: () => askOwn('open-question'),
  sessionQuestion: () => waitsFor([{ ...form, jobId: 'wait_0' }], sessionHosts()[0].sessions.slice(2, 3)),
  sessionPermission: () => waitsFor([{ ...pending.get('izin')!, jobId: 'wait_0', approvalType: undefined }]),
  sessionTwo: () => waitsFor([questions.get('choice')!, { ...pending.get('izin')!, jobId: 'wait_1', approvalType: undefined }]),
  notices: () => { reset(); phoneNotices = true; setState('asleep'); showNotices(); },
  // As if the computer had just started, whatever the tests before left behind.
  fresh: () => {
    [hasChats, isLineCut, watchDelay, phoneNotices, nap, watched, activeChat, hosts] = [true, false, 0, false, null, null, '', []];
    [chats, opened, sessionTalk, changed, goneSessions].forEach((known) => known.clear());
    hasComposer = false;
    reviews = null;
    canCreate = false;
    voiceNote = undefined;
    olderFailures = 0;
    setups.clear();
    [olderCount, olderOfFirst] = [OLDER.length, 3];
    napNoteIds = [];
    mutedSessions = [];
    setState('asleep');
    reset();
  },
  // The phone reads the lists when a line opens, so this one drops it.
  reviews: () => showReviews([
    review('fener', 'Fenerin son gecesi'),
    review('kayik', 'Boş dönen kayık', { group: 'approved', turn: 2, at: Date.now() / 1000 - 90_000, arrived_at: Date.now() / 1000 - 95_000 }),
  ], [{ id: 'ses_2', title: 'Haftalık rapor', status: 'waiting', step: 'Onayını bekliyor', asks: 'approval', updatedAt: Date.now() }]),
  reviewTwo: () => showReviews([
    review('fener', 'Fenerin son gecesi'),
    review('pusula', 'Kuzeyi göstermeyen pusula', { renewed: true, note: 'Son cümle daha yavaş okunsun', arrived_at: Date.now() / 1000 - 7200 }),
  ]),
  /** Asks whether the video goes out, tomorrow at eight in the evening. */
  reviewPublish: () => showReviews([review('fener', 'Fenerin son gecesi', { question: 'publish', publish_at: new Date(Date.now() + 86_400_000).setHours(20, 0, 0, 0) / 1000 })]),
  /** The machine is off and told nothing of the session. */
  reviewAway: () => {
    opened.set('ses_far', { lines: [], failed: 'unreachable', message: 'Oyun bilgisayarı şu an cevap vermiyor.' });
    showReviews([review('fener', 'Fenerin son gecesi', { session: { hostId: 'c', sessionId: 'ses_far', title: 'Hikâye Shorts', hostLabel: 'Oyun bilgisayarı' } })]);
  },
  reviewLoose: () => showReviews([review('fener', 'Fenerin son gecesi', { session: undefined })]),
  /** Another file takes the place of the first video. */
  reviewRenewed: () => { const card = reviews?.[0]; if (card) Object.assign(card, { sha: 'b'.repeat(64), turn: card.turn + 1, renewed: true, group: 'waiting', undoable: false }); },
  noticeReview: () => {
    const card = reviews?.[0];
    // Answered at once: the test asks again after ten seconds, which would send a second notice.
    if (card) void notify({ title: 'Video onay bekliyor', body: card.title, data: { kind: 'review', story: card.story, sha: card.sha, ...(card.session && { hostId: card.session.hostId, sessionId: card.session.sessionId }) } });
  },
  noticePermission: () => {
    waitsFor([{ ...pending.get('izin')!, jobId: 'wait_0', approvalType: undefined }]);
    return notify({ title: 'Ödeme ekranı düzeni', body: 'İznini bekliyor: Eski yedekleri sil', data: { kind: 'permission', hostId: 'a', sessionId: 'wait_0', itemId: 'p1' } });
  },
  noticeQuestion: () => {
    const item = { ...questions.get('open-question')!, jobId: 'wait_0' };
    waitsFor([item]);
    return notify({ title: 'Ödeme ekranı düzeni', body: item.title, data: { kind: 'question', hostId: 'a', sessionId: 'wait_0', itemId: item.id, canReply: true } });
  },
  thousand: () => { reset(); show({ type: 'work', cards: [] }); sessionTalk.set('ses_4', thousand()); showSessions(sessionHosts()); },
  olderFails: () => { olderFailures = 1; },
  oldServer: () => { hasChats = false; setState('asleep'); },
  newServer: () => { hasChats = true; sessionTalk.clear(); setState('asleep'); },
  // The computer goes for a while; the phone keeps knocking.
  // A machine that tells what its sessions are written with; the first one works on something.
  newSession: () => { reset(); hasComposer = canCreate = true; made.clear(); setState(voiceState); show({ type: 'work', cards: [] }); showSessions(sessionHosts()); },
  composer: () => { reset(); hasComposer = true; show({ type: 'work', cards: [] }); showSessions(sessionHosts()); },
  turnEnds: () => { if (watched) return endTurn(watched.sessionId); },
  lineCut: () => { isLineCut = true; phones.forEach((phone) => phone.close()); },
  lineBack: () => { isLineCut = false; },
  // Something was said while the phone was away.
  saidMeanwhile: () => { saidIn('wait_0').push({ id: `n${Date.now()}`, role: 'assistant', at: Date.now(), parts: [{ type: 'text', text: 'Sen yokken bitti' }] }); },
  slowNet: () => { watchDelay = 5000; },
  // The first machine drops off the network while the computer stays, then comes back with news.
  machineAway: () => {
    showSessions(hosts.map((host) => (host.id === 'a' ? { ...host, online: false } : host)));
    if (watched) show({ ...sessionMessage(watched.hostId, watched.sessionId), pending: null, lines: [], failed: 'unreachable', message: `${LABEL} şu an cevap vermiyor.` });
  },
  machineBack: () => {
    scenes.saidMeanwhile();
    showSessions(hosts.map((host) => (host.id === 'a' ? { ...host, online: true } : host)));
    showWatched();
  },
  sessionSettled: () => settle('wait_0'),
  sessionAway: () => {
    opened.set('wait_0', { lines: [], failed: 'unreachable', message: `${LABEL} şu an cevap vermiyor.` });
    showSessions(hosts.map((host) => ({ ...host, sessions: host.sessions.map((row) => ({ ...row, updatedAt: Date.now() })) })));
  },
  form: () => { reset(); show({ type: 'work', cards: [] }); show({ type: 'pending', item: form }); },
  waiting: () => { reset(); show({ type: 'work', cards: [card({ status: 'waiting', steps: [...steps, { id: 's4', text: 'Onayını bekliyor', status: 'waiting' }] })] }); show({ type: 'pending', item: pending.get('soru')! }); },
  mail: () => { reset(); show({ type: 'work', cards: [] }); mailId = `g${Date.now()}`; show({ type: 'pending', item: { ...pending.get('mail')!, id: mailId } }); },
  order: () => { reset(); show({ type: 'work', cards: [] }); show({ type: 'pending', item: pending.get('siparis')! }); },
  chats: () => {
    chats.clear();
    said('c1', 'Ödeme ekranındaki derleme', 60_000, Array.from({ length: 8 }, () => [history[0].text, LONG_ANSWER]).flat());
    said('c2', 'Pi5 yedeği alınmış mı', 3_600_000, ['Pi5 yedeği alınmış mı?', RESULT], { state: 'running' });
    said('c3', 'Tatil için otel ve uçak karşılaştırması, haziran ayının ikinci haftası', 86_400_000, ['Otelleri karşılaştır', 'Üç otel buldum, en uygunu denize iki yüz metre uzakta.']);
    said('c4', 'Eski yedekler', 5 * 86_400_000, ['Eski yedekleri temizle', 'Silmeden önce onayını bekliyorum.']);
    said('c5', 'Kitap önerileri', 40 * 86_400_000, ['Bir kitap öner', 'Kısa hikâyelerle başlayabilirsin.'], { archived: true });
    enterChat('c1');
  },
  chatResult: () => { chats.get('c2')!.state = 'idle'; show(chatList()); notice('c2', 'result', RESULT); },
  chatApproval: () => { chats.get('c4')!.state = 'waiting'; show(chatList()); notice('c4', 'approval', 'Eski yedekleri sil'); },
  spokenYes: () => show({ type: 'approve.request', itemId: mailId }),
  'face-enrolled': enrollFace,
  'face-match': () => face('match'),
  'face-nomatch': () => face('nomatch'),
  done: () => { reset(); show({ type: 'work', cards: [finished()] }); show({ type: 'history', lines: [...talk, { id: 'k3', role: 'vega', source: 'manager', text: RESULT, final: true, at: Date.now() }] }); },
  sessions: () => showSessions(sessionHosts()),
  // As many as two real machines have, with several that wait and run.
  manySessions: () => {
    [olderOfFirst, olderCount] = [330, 953];
    const [first, second, third] = sessionHosts();
    const now = (from: number, to: number, prefix: string, more: Partial<Session>) => OLDER.slice(from, to).map((title, index): Session => ({ id: `${prefix}${index}`, title, status: 'running', updatedAt: Date.now() - index * 1000, ...more }));
    showSessions([
      { ...first, sessions: [...first.sessions, ...now(0, 2, 'busy_a', { step: 'Dosyaları okuyor', stepKind: 'read' })] },
      { ...second, sessions: [...now(2, 3, 'asks_b', { status: 'waiting', asks: 'answer' }), ...now(3, 5, 'busy_b', { step: 'Dosyayı düzenliyor', stepKind: 'write' })] },
      third,
    ]);
  },
  listening: () => setState('listening'),
  thinking: () => setState('thinking'),
  speaking: async () => sayResult(await voice()),
  longSpeech: async () => {
    await sayResult();
    await speakLong();
  },
  spokenQuestion: async () => {
    askOwn('choice');
    setState('speaking');
    await speakLong();
  },
  nap: () => setNap({ since: Date.now() }),
  // What the owner says during the rest of a nap, a minute apart.
  napNotes: () => NAP_NOTES.forEach((text, index) => {
    napNoteIds.push(`said-n${index}`);
    show({ type: 'transcript', id: `said-n${index}`, role: 'user', text, final: true, at: Date.now() + (index + 1) * 60_000, napping: true });
  }),
  timedNap: () => setNap({ since: Date.now(), until: new Date().setHours(23, 30, 0, 0) }),
  awake: () => setNap(null),
  hangup: () => setState('asleep'),
  otherVoice: () => { voiceNote = 'Konuşma: yedek ses'; setState('asleep'); },
  // As long as a conversation gets, with rows of very different heights.
  long: () => {
    const [images, videos, sounds, documents] = ['image', 'video', 'audio', 'file'].map(mediaOf);
    const kinds: Array<Partial<Line>> = [{ media: images.slice(0, 1) }, {}, { media: images }, { media: videos }, {}, { media: sounds }, { page: { html: page } }, { media: documents }, {}, { media: images.slice(1, 2) }];
    show({ type: 'history', lines: Array.from({ length: 200 }, (_, index) => ({
      id: `long${index}`, role: index % 5 === 1 ? 'user' : 'vega', source: 'manager', final: true, at: Date.now() - (200 - index) * 60_000,
      text: `Satır ${index + 1}. ${'Uzun bir cevap. '.repeat(index % 7)}`.trim(), ...(index === 199 ? {} : kinds[index % 10]),
    })) });
  },
  image: () => showMedia('Ekranın son hali.', mediaOf('image').slice(0, 1)),
  images: () => showMedia('Dört ekran yan yana.', mediaOf('image')),
  video: () => showMedia('Ekran kaydı.', mediaOf('video')),
  audio: () => showMedia('Ses kaydı.', mediaOf('audio')),
  files: () => showMedia('Rapor ve tablo.', mediaOf('file')),
  gone: () => showMedia('Bu dosya silindi.', ['image', 'video', 'audio', 'file'].map((kind) => ({ ...mediaOf(kind)[0], id: `gone-${kind}` }))),
  rich: () => show({ type: 'transcript', id: `m${Date.now()}`, role: 'vega', source: 'manager', text: 'Ödeme ekranını düzelttim, ayrıntısı ekranda.', screen: RICH, final: true, at: Date.now() }),
  picturePage: () => {
    const images = mediaOf('image').slice(0, 2);
    const html = `${page}${images.map(({ id }) => `<img src="vega-media:${id}" style="width:100%">`).join('')}`;
    show({ type: 'transcript', id: `m${Date.now()}`, role: 'vega', source: 'manager', text: 'Resimli özet', page: { html, images }, final: true, at: Date.now() });
  },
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
  const say = (role: string, text: string, extra: Pick<Line, 'source' | 'page' | 'media' | 'napping'> = {}) => send({ type: 'transcript', id: `l${++count}`, role, text, final: true, at: Date.now(), ...extra });
  const state = (name: string) => send(stateMessage(name));
  const ask = (item: Item | null) => send({ type: 'pending', item });
  const answered = ({ itemId = '', answers = {} }: Incoming) => {
    const item = [form, ...questions.values()].find(({ id }) => id === itemId);
    const pairs = (item?.questions ?? []).filter(({ key }) => answers[key]).map(({ key, text }) => ({ question: text, answer: [answers[key]].flat().join(', ') }));
    if (pairs.length) send({ type: 'transcript', id: `l${++count}`, role: 'user', text: pairs.map(({ answer }) => answer).join(', '), final: true, at: Date.now(), reply: { id: itemId, questions: pairs } });
  };
  switch (message.type) {
    case 'hello':
      if (chats.size) return enterChat(activeChat), state('asleep');
      send({ type: 'history', lines: history });
      send({ type: 'jobs', jobs });
      ask(null);
      state('asleep');
      send({ type: 'sessions', hosts });
      if (!phoneNotices) return;
      return showNotices();
    case 'notices.set':
      noticeSettings = { ...noticeSettings, ...message.settings };
      return showNotices();
    case 'notices.mute': {
      const { hostId = '', sessionId = '', muted } = message;
      mutedSessions = [...mutedSessions.filter((place) => place.hostId !== hostId || place.sessionId !== sessionId), ...(muted ? [{ hostId, sessionId }] : [])];
      return showNotices();
    }
    case 'nap':
      setNap(message.on === false ? null : { since: Date.now() });
      return say('vega', nap ? 'Tamam, uyuyorum. Seni dinlemiyorum ama gerekirse konuşurum.' : 'Pi5 yedeğini kontrol et işi bitti.', { source: 'system' });
    case 'utterance':
      if (!message.nap) return;
      napNoteIds.push(`said-${message.id}`);
      return send({ type: 'transcript', id: `said-${message.id}`, role: 'user', text: message.text, final: true, at: message.startedAt ?? Date.now(), napping: true });
    case 'nap.notes.clear':
      napNoteIds.forEach((id) => show({ type: 'transcript', id, role: 'user', text: '', final: true, at: Date.now() }));
      napNoteIds = [];
      return;
    case 'wake':
      return state('listening');
    case 'sleep':
      return state('asleep');
    case 'interrupt':
      return state('listening');
    case 'approve':
      ask(null);
      return say('narrator', message.decision === 'approve' ? `Onayın geldi, iş sürüyor. ${message.scope ?? 'once'} ${message.method}` : 'Reddettin, iş durdu.');
    case 'session.open':
      return send(sessionMessage(message.hostId ?? '', message.sessionId ?? ''));
    case 'session.watch':
      watched = { hostId: message.hostId ?? '', sessionId: message.sessionId ?? '' };
      setTimeout(() => {
        showWatched();
        showSetup();
      }, watchDelay);
      return;
    case 'session.older': {
      const { hostId = '', sessionId = '', from = '' } = message;
      const asked = { type: 'session.older' as const, hostId, sessionId, from: String(from) };
      if (olderFailures > 0) {
        olderFailures -= 1;
        return send({ ...asked, ok: false, message: 'Eski mesajlar okunamadı.' });
      }
      setTimeout(() => send({ ...asked, ok: true, ...before(sessionId, Number(from)) }), 200);
      return;
    }
    case 'session.options':
      return send({ type: 'session.options', hostId: message.hostId ?? '', ok: true, engines, ...(message.directory && { directory: message.directory, isRepository: message.directory === projects[0].path }) });
    case 'session.places':
      return send({ type: 'session.places', hostId: message.hostId ?? '', ok: true, projects, model: { providerID: 'claude', id: 'opus' } });
    case 'session.create':
      return createSession(message, send);
    case 'session.accounts':
      return send({ type: 'session.accounts', hostId: message.hostId ?? '', engine: message.engine ?? '', ok: true, accounts });
    case 'session.choose': {
      const { hostId = '', sessionId = '', messageId } = message;
      const problem = choose(sessionId, message);
      return send({ type: 'session.done', hostId, sessionId, action: 'choose', messageId, ok: !problem, message: problem });
    }
    case 'session.unqueue':
    case 'session.sendNow': {
      const { type, hostId = '', sessionId = '', messageId, itemId } = message;
      const { queue } = setupOf(sessionId);
      const [item] = queue.splice(queue.findIndex(({ id }) => id === itemId), 1);
      if (type === 'session.sendNow') void writeTo(sessionId, item.messageId, item.text, item.files);
      showSetup();
      return send({ type: 'session.done', hostId, sessionId, action: type.slice('session.'.length), messageId, ok: true });
    }
    case 'session.unwatch':
      watched = null;
      return;
    case 'sessions.all':
      isCatalogWatched = message.on !== false;
      return showCatalog();
    case 'session.rename':
    case 'session.unread':
    case 'session.mute':
    case 'session.archive':
    case 'session.delete': {
      const { type, hostId = '', sessionId = '', messageId } = message;
      const ok = changeSession(message);
      return send({ type: 'session.done', hostId, sessionId, action: type.slice('session.'.length), messageId, ok });
    }
    case 'session.step': {
      const { hostId = '', sessionId = '', messageId = '', stepId = '', part = 'output', file } = message;
      const from = Number(message.from ?? 0);
      const whole = part === 'diff' ? diffLines.join('\n') : OUTPUT;
      const next = from + PAGE < whole.length ? from + PAGE : null;
      return send({ type: 'session.step', hostId, sessionId, messageId, stepId, part, file, from, ok: true, text: whole.slice(from, from + PAGE), next, ...(part === 'diff' ? { path: 'Sources/OdemeEkrani.swift' } : { command: 'swift test --filter Odeme' }) });
    }
    case 'session.image': {
      const { hostId = '', sessionId = '', messageId = '', n = 0 } = message;
      const item = mediaOf('image')[messageId === 'm4' ? 1 : 0];
      return send({ type: 'session.image', hostId, sessionId, messageId, n, ok: Boolean(item), item, ...(!item && { message: 'Bu dosya artık yok.' }) });
    }
    case 'session.send': {
      const { hostId = '', sessionId = '', messageId = '', text } = message;
      if (text === 'olmaz') return send({ type: 'session.done', hostId, sessionId, action: 'send', messageId, ok: false, message: 'Oturum bu mesajı almadı.' });
      const names = (message.attachments ?? []).flatMap((id) => uploads.get(id)?.item.name ?? []);
      if (hasComposer && message.waits && isBusy(sessionId)) {
        setupOf(sessionId).queue.push({ id: `q${messageId}`, messageId, text, files: names, isSending: false });
        showSetup();
        return send({ type: 'session.done', hostId, sessionId, action: 'send', messageId, ok: true, isQueued: true });
      }
      const isNew = !saidIn(sessionId).some(({ id }) => id === messageId);
      void writeTo(sessionId, messageId, text, names);
      if (text === 'kop' && isNew) return ws.close();
      return send({ type: 'session.done', hostId, sessionId, action: 'send', messageId, ok: true });
    }
    case 'session.stop': {
      const { hostId = '', sessionId = '' } = message;
      saidIn(sessionId).push({ id: `stop${Date.now()}`, role: 'assistant', at: Date.now(), parts: [{ type: 'stopped' }] });
      setStatus(sessionId, 'stopped');
      return send({ type: 'session.done', hostId, sessionId, action: 'stop', ok: true });
    }
    case 'session.reply': {
      const { hostId = '', sessionId = '', itemId = '' } = message;
      const isWaiting = opened.get(sessionId)?.pending?.id === itemId;
      if (isWaiting) settle(sessionId);
      return send(sessionMessage(hostId, sessionId, { itemId, result: isWaiting ? 'sent' : 'gone' }));
    }
    case 'answer':
      answered(message);
      ask(null);
      send({ type: 'question', item: null });
      return say('narrator', `Yanıtın iletildi: ${message.answer}`);
    case 'chat.new':
    case 'chat.open':
    case 'chat.reset':
    case 'chat.rename':
    case 'chat.archive':
      return changeChat(message);
    case 'text': {
      if (nap) {
        napNoteIds.push(`l${count + 1}`);
        return say('user', message.text, { napping: true });
      }
      const media = (message.files ?? []).flatMap((id) => uploads.get(id)?.item ?? []);
      say('user', message.text || media.map(({ name }) => name).join(', '), media.length ? { media } : {});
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
  async fetch(request, server) {
    const { pathname } = new URL(request.url);
    const scene = pathname.startsWith('/scene/') && new Map<string, () => void | Promise<void>>(Object.entries(scenes)).get(pathname.slice('/scene/'.length));
    if (scene) {
      void scene();
      return new Response('ok\n');
    }
    if (pathname === '/api/vega/ws' && !isLineCut && server.upgrade(request)) return;
    if (pathname.startsWith('/api/vega/reviews')) return serveReviews(request, pathname.split('/').slice(4));
    if (pathname.startsWith('/api/vega/media')) return serveMedia(request, decodeURIComponent(pathname.split('/')[4] ?? ''));
    switch (pathname) {
      case '/health':
        return Response.json({ status: 'ok' });
      case '/auth/url-token':
        return Response.json({ token: 'scripted' });
      case '/api/client-auth/pairing/redeem':
        return Response.json({ server: { label: LABEL }, clientToken: 'scripted' });
      case '/api/client-auth/connection/candidates':
        return Response.json({ label: LABEL, candidates: [] });
      case '/api/push/apns-token':
        if (request.method === 'POST') ({ pushKey } = await request.json());
        return Response.json({ ok: true });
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
