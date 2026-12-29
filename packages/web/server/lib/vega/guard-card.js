import { RECIPIENT_KEY, tokensOf } from '../engine/guard.js';

const TITLES = {
  'send-outside': 'Başkasına gönderilsin mi?',
  'opaque-send': 'Senin adına yazan komut çalışsın mı?',
  'event-invite': 'Davetli takvim kaydı değişsin mi?',
  'tool-delete': 'Silinsin mi?',
  'payment-tool': 'Ödeme veya sipariş yapılsın mı?',
  'security-device': 'Kilit veya alarm değişsin mi?',
  'bulk-change': 'Toplu değişiklik yapılsın mı?',
  'share-publish': 'Paylaşılsın veya yayımlansın mı?',
  'repo-create': 'Yeni repo açılsın mı?',
  'repo-public': 'Repo herkese açılsın mı?',
  'critical-pattern': 'Kritik iş yapılsın mı?',
};
// What the owner has to see first: from whom, to whom, about what. Any other field keeps its own name and comes last.
const LABELS = [
  ['Gönderen', /^(from|sender|account|mailbox)$/i],
  ['Kime', /^(to|recipients?|emails?|(phone_?)?numbers?)$/i],
  ['Bilgi', /^cc$/i],
  ['Gizli bilgi', /^bcc$/i],
  ['Davetliler', /attendee|invitee|guest|participant/i],
  ['Alıcı', RECIPIENT_KEY],
  ['Konu', /^subject$/i],
  ['Başlık', /^(title|summary|name)$/i],
  ['Yer', /^(location|restaurant|store|shop|merchant)$/i],
  ['Tutar', /^(amount|price|total|cost)$/i],
  ['Ürün', /^(items?|products?)$/i],
  ['Başlangıç', /^start(_?time|_?date)?$/i],
  ['Bitiş', /^end(_?time|_?date)?$/i],
  ['Metin', /^(body|text|message|content|html_?body|description)$/i],
  ['Komut', /^command$/i],
];
// Only exact names: a tool that does anything more or else keeps its own name, so the card never says less than what runs.
const ACTIONS = new Map(Object.entries({
  'send message': 'Mesaj gönderme',
  'send email': 'E-posta gönderme',
  'send mail': 'E-posta gönderme',
  'send sms': 'SMS gönderme',
  'send draft': 'Taslağı gönderme',
  'reply to message': 'Mesajı yanıtlama',
  'reply to email': 'E-postayı yanıtlama',
  'forward message': 'Mesajı iletme',
  'forward email': 'E-postayı iletme',
  'create event': 'Etkinlik oluşturma',
  'update event': 'Etkinliği değiştirme',
  'delete event': 'Etkinliği silme',
  'cancel event': 'Etkinliği iptal etme',
  'respond to event': 'Etkinlik davetini yanıtlama',
  'delete message': 'Mesajı silme',
  'delete email': 'E-postayı silme',
  'delete thread': 'Yazışmayı silme',
  'delete draft': 'Taslağı silme',
  'delete file': 'Dosyayı silme',
  'share file': 'Dosyayı paylaşma',
  'place order': 'Sipariş verme',
  'create order': 'Sipariş oluşturma',
  'cancel order': 'Siparişi iptal etme',
  'create reservation': 'Rezervasyon yapma',
  'cancel reservation': 'Rezervasyonu iptal etme',
  'unlock door': 'Kapı kilidini açma',
  'lock door': 'Kapıyı kilitleme',
}));
const MAX_VALUE_CHARS = 300;
const MAX_FIELDS = 8;

const plain = (value) => {
  if (Array.isArray(value) && value.every((entry) => !(entry instanceof Object))) return value.join(', ');
  return value instanceof Object ? JSON.stringify(value) : String(value);
};

const shown = (value) => {
  const line = plain(value).replace(/\s+/g, ' ').trim();
  return line.length > MAX_VALUE_CHARS ? `${line.slice(0, MAX_VALUE_CHARS)}…` : line;
};

/** `mcp__claude_ai_Gmail_069f27f4__send_message` as a person reads it: the connector and what it does. */
const toolNames = (tool) => {
  const [, server = '', name = ''] = /^mcp__(.+?)__(.+)$/.exec(tool) ?? [];
  if (!name) return { connector: tool, action: '' };
  return { connector: server.replace(/^claude_ai_/, '').replace(/_/g, ' '), action: ACTIONS.get(tokensOf(tool).join(' ')) ?? name.replace(/_/g, ' ') };
};

const rankOf = (key) => {
  const at = LABELS.findIndex(([, pattern]) => pattern.test(key));
  return at === -1 ? LABELS.length : at;
};

/** The card for a call the brain may not make alone: what it is, whose account it uses, and who and what it touches. */
export const guardCard = ({ rule, tool, input = {} }) => {
  const { connector, action } = toolNames(tool);
  const given = Object.entries(input)
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([key, value]) => ({ rank: rankOf(key), label: LABELS[rankOf(key)]?.[0] ?? key.replace(/_/g, ' '), value: shown(value) }))
    .sort((one, other) => one.rank - other.rank);
  const fields = [
    { label: 'Hesap', value: connector },
    ...given.slice(0, MAX_FIELDS).map(({ label, value }) => ({ label, value })),
  ];
  if (given.length > MAX_FIELDS) fields.push({ label: 'Ayrıca', value: `${given.length - MAX_FIELDS} alan daha` });
  if (action) fields.push({ label: 'İşlem', value: action });
  return {
    title: TITLES[rule] ?? 'Bu iş yapılsın mı?',
    fields,
    detail: fields.map(({ label, value }) => `${label}: ${value}`).join('\n'),
  };
};
