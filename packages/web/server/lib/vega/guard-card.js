const TITLES = {
  'send-outside': 'Başkasına gönderilsin mi?',
  'opaque-send': 'Senin adına yazan komut çalışsın mı?',
  'event-invite': 'Davetli takvim kaydı değişsin mi?',
  'tool-delete': 'Silinsin mi?',
  'payment-tool': 'Ödeme veya sipariş yapılsın mı?',
  'security-device': 'Kilit veya alarm değişsin mi?',
  'bulk-change': 'Toplu değişiklik yapılsın mı?',
  'share-publish': 'Paylaşılsın veya yayımlansın mı?',
  'critical-pattern': 'Kritik iş yapılsın mı?',
};
const MAX_VALUE_CHARS = 200;
const MAX_FIELDS = 8;

const shown = (value) => {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  const line = String(text).replace(/\s+/g, ' ').trim();
  return line.length > MAX_VALUE_CHARS ? `${line.slice(0, MAX_VALUE_CHARS)}…` : line;
};

/** `mcp__claude_ai_Gmail__send_message` as a person reads it: `Gmail: send message`. */
const toolLabel = (tool) => {
  const [, server = '', name = ''] = /^mcp__(.+?)__(.+)$/.exec(tool) ?? [];
  if (!name) return tool;
  return `${server.replace(/^claude_ai_/, '').replace(/_/g, ' ')}: ${name.replace(/_/g, ' ')}`;
};

/** The card for a call the brain may not make alone: what it is, and who and what it touches. */
export const guardCard = ({ rule, tool, input = {} }) => {
  const fields = Object.entries(input).filter(([, value]) => value !== undefined && value !== null && value !== '');
  const lines = fields.slice(0, MAX_FIELDS).map(([key, value]) => `${key}: ${shown(value)}`);
  if (fields.length > MAX_FIELDS) lines.push(`ve ${fields.length - MAX_FIELDS} alan daha`);
  return { title: TITLES[rule] ?? 'Bu iş yapılsın mı?', detail: [toolLabel(tool), ...lines].join('\n') };
};
