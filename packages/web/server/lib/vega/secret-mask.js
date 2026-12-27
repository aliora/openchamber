export const MASK = '***';
// Keys and tokens recognised by their own format, wherever they appear.
const KEY_FORMATS = [
  /AIza[0-9A-Za-z_-]{30,}/g,
  /\bsk-[A-Za-z0-9_-]{20,}/g,
  /\bgh[opusr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxox[abpr]-[A-Za-z0-9-]{10,}/g,
  /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
];
export const SECRET_NAME = '(?:api[_-]?key|access[_-]?key|token|secret|password|passwd|pwd|key)';
// A value after a secret-sounding name: `token=…`, `"password":"…"`, `'api_key': '…'`.
const NAMED_SECRET = new RegExp(`(["']?\\b\\w*${SECRET_NAME}["']?\\s*[=:]\\s*["']?)([^\\s"',;&}]+)`, 'gi');
const HEADER_SECRET = /((?:authorization|proxy-authorization)\s*:\s*(?:bearer|basic|token)?\s*|\bbearer\s+)([^\s"',;]+)/gi;
const FLAG_SECRET = /(--(?:password|passwd|token|secret|api-key|apikey)(?:=|\s+))([^\s"']+)/gi;
// `postgres://user:pass@host`: the password between the user and the host.
const URL_CREDENTIALS = /(\b[a-z][a-z0-9+.-]{0,30}:\/\/[^:@\s/]*:)[^@\s/]+(@)/gi;
// mysql style "-psecret": the value is glued to the flag.
const GLUED_PASSWORD = /((?:^|\s)-p)([^\s-]\S*)/g;

/** Only what is a secret by its own format: masking `key = …` as well would break the script of a page. */
export const maskKnownKeys = (text) =>
  KEY_FORMATS.reduce((masked, format) => masked.replace(format, MASK), String(text ?? '')).replace(URL_CREDENTIALS, `$1${MASK}$2`);

/** Hides keys, tokens, passwords and URL credentials in free text; Vega's log, read tools and approval audit share it. */
export const maskSecrets = (text) =>
  maskKnownKeys(text)
    .replace(HEADER_SECRET, `$1${MASK}`)
    .replace(NAMED_SECRET, `$1${MASK}`)
    .replace(FLAG_SECRET, `$1${MASK}`)
    .replace(GLUED_PASSWORD, `$1${MASK}`);
