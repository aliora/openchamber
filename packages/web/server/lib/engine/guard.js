// The calls the owner answers every time, whatever the permission mode: the rules behind a session's `guarded` flag.
// Pure and on the server, so no wording in a prompt or in an incoming mail can talk its way past them.

const words = (...list) => new Set(list.join(' ').split(' '));

const READ = words(
  'get list search read find fetch lookup query view show check describe count estimate quote balance suggest status',
  'whoami inspect preview analyze resolve explore export download is has', 'wait display',
);
const WRITE = words(
  'create update add set edit modify insert append write put patch label unlabel mark unmark untrash save upload import copy move rename',
  'duplicate generate make build draft attach detach connect disconnect assign organize select toggle enable disable start stop pause resume',
  'play skip next previous open close complete finish restore archive unarchive apply convert upscale transcribe design sync refresh track log',
  'prepare finalize register render schedule snooze reschedule rebase train turn',
);
const SEND = words('send reply forward respond dial sms message email mail dm notify outbound invite rsvp request text call ring contact submit');
const SHARE = words('share unshare publish unpublish deploy release merge post repost tweet comment grant revoke');
const DELETE = words('delete remove trash clear purge erase destroy drop wipe discard empty uninstall cancel unsubscribe expunge');
const PAY = words('pay purchase buy checkout charge refund transfer subscribe rent book reserve donate withdraw reorder renew topup');
const OPAQUE = words('exec execute invoke dispatch eval evaluate run');
const BULK = words('bulk mass batch all');
const SECURITY = words('lock unlock door garage arm disarm siren burglar');

const PAY_OBJECT = words('order payment purchase subscription booking reservation checkout invoice');
const MESSAGE_OBJECT = words('message comment invite invitation mail email sms reply post');
const EVENT_OBJECT = words('event meeting appointment');
const SHARE_OBJECT = words('sharing permission permissions visibility access');
const HOME = words('hass home device service entity scene');

/** The fields that name the people a call reaches. */
export const RECIPIENT_KEY = /attendee|invitee|guest|participant|recipient|^(to|cc|bcc|emails?|(phone_?)?numbers?|share_?with)$/i;
const LIST_KEY = /(ids|items|operations|requests|events|messages|entries|records)$/i;
const SECURITY_TARGET = /\b(lock|unlock|door|garage|alarm|disarm|kilit|kap[ıi])/i;
const BULK_ITEMS = 3;

// Shell programs that write to other people in the owner's name.
const SHELL_SEND = /\bosascript\b[\s\S]*\b(mail|messages|whatsapp|facetime|calendar|reminders|contacts)\b|(^|[\s;&|(/])(sendmail|mailx?|mutt|msmtp|imsg)\s|\bshortcuts\s+run\b/i;

const REPO = words('repo repos repository repositories');
const REPO_MAKERS = words('create fork new make generate import duplicate copy init add');
// What may stand between the two words of a new repository's tool, or after them (`create_repository_from_template`).
const REPO_FILLERS = words('a an new private public org organization user github gitlab from using with template for in and or');

// A new repository, by a git host's own program or by its web API. Read across quotes and wrapped lines, wherever it stands in the command.
const HOST_API_REPOS = String.raw`(user\/repos|orgs\/[^\/\s]+\/repos|repos\/[^\/\s]+\/[^\/\s]+\/(forks|generate)|api\/v4\/projects)(?![\w/])`;
const SHELL_REPO = [
  /(^|[\s;&|(/])(gh|glab|hub|tea)(\s+(-R|--repo|--hostname)[\s=]\S+)*\s+(repos?|project)\s+(create|new|fork|import)(?![\w-])/i,
  /(^|[\s;&|(/])hub\s+(create|fork)(?![\w-])/i,
  new RegExp(String.raw`\bgh\s+api\b(?=[^;|&]*\s(-X\s*POST|--method[\s=]POST|-[fF]|--(raw-)?field|--input)(?![\w-]))(?![^;|&]*\s(-X\s*|--method[\s=])GET\b)[^;|&]*${HOST_API_REPOS}`, 'i'),
  new RegExp(String.raw`\b(curl|wget|https?|xh)\b(?=[^;|]*\s(-X\s*POST|--request[\s=]POST|POST|-d|--data\S*|--json|--post-\S+|-F|--form)(?![\w-]))[^;|]*${HOST_API_REPOS}`, 'i'),
  /\b(createRepository|cloneTemplateRepository)\b/,
];
const SHELL_REPO_PUBLIC = [
  /\bgh\b[^;|&]*\srepo\s+edit\b[^;|&]*--visibility[\s=]public\b/i,
  /\brepos\/[^\/\s]+\/[^\/\s]+(?![\w/])[^;|]*(\bprivate["']?\s*[=:]\s*false|\bvisibility["']?\s*[=:]\s*["']?public)\b/i,
];

const shellRule = (command) => {
  if (SHELL_SEND.test(command)) return 'opaque-send';
  const plain = command.replace(/\\\r?\n/g, ' ').replace(/["'\\]/g, '');
  if (SHELL_REPO.some((pattern) => pattern.test(plain))) return 'repo-create';
  return SHELL_REPO_PUBLIC.some((pattern) => pattern.test(plain)) ? 'repo-public' : null;
};

const isEmpty = (value) => value === undefined || value === null || value === '' || value === false || (Array.isArray(value) && value.length === 0);
const isRecord = (value) => value instanceof Object && !Array.isArray(value);

/** Every named value in the input, nested ones too. */
export const fieldsOf = (input, depth = 0) => {
  if (Array.isArray(input)) return depth > 6 ? [] : input.flatMap((item) => fieldsOf(item, depth + 1));
  if (!isRecord(input) || depth > 6) return [];
  return Object.entries(input).flatMap(([key, value]) => [[key, value], ...fieldsOf(value, depth + 1)]);
};

/** `mcp__server__sendMessage` to `['send', 'message']`. */
export const tokensOf = (tool) => {
  const afterServer = tool.indexOf('__', 'mcp__'.length);
  const name = afterServer === -1 ? tool.slice('mcp__'.length) : tool.slice(afterServer + 2);
  return name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
};

const VERBS = [READ, WRITE, SEND, SHARE, DELETE, PAY, OPAQUE];
export const verbOf = (tokens) => tokens.find((token) => VERBS.some((set) => set.has(token)));

/** `create_repository` and `fork_repo`, not `create_repository_issue`. */
const makesRepo = (tokens) =>
  tokens.some((token) => REPO.has(token)) && tokens.some((token) => REPO_MAKERS.has(token)) && tokens.every((token) => REPO.has(token) || REPO_MAKERS.has(token) || REPO_FILLERS.has(token));
const opensRepo = (tokens, fields) =>
  tokens.some((token) => REPO.has(token)) &&
  fields.some(([key, value]) => (/^visibility$/i.test(key) && /^public$/i.test(String(value))) || (/^(is_?)?private$/i.test(key) && /^false$/i.test(String(value))));

const connectorRule = (tool, input) => {
  const tokens = tokensOf(tool);
  if (makesRepo(tokens)) return 'repo-create';
  const names = (set) => tokens.some((token) => set.has(token));
  const verb = verbOf(tokens);
  const is = (set) => verb !== undefined && set.has(verb);

  // `search_and_delete` starts with a harmless verb.
  if (is(READ) && !tokens.includes('and')) return null;
  const drafting = tokens.includes('draft') || tokens.includes('drafts');
  const fields = fieldsOf(input);

  if (opensRepo(tokens, fields)) return 'repo-public';
  if (is(PAY) || (names(PAY_OBJECT) && !is(READ))) return 'payment-tool';
  if (names(SECURITY)) return 'security-device';
  if ((names(HOME) || tokens.includes('turn')) && SECURITY_TARGET.test(JSON.stringify(input ?? '').replace(/_/g, ' '))) return 'security-device';
  if (names(BULK) || fields.some(([key, value]) => LIST_KEY.test(key) && Array.isArray(value) && value.length >= BULK_ITEMS)) return 'bulk-change';
  if (tokens.includes('and') && names(DELETE)) return 'tool-delete';
  if (is(DELETE) || (tokens.includes('spam') && is(WRITE) && !tokens.includes('unmark'))) return 'tool-delete';
  if (names(EVENT_OBJECT)) {
    if (is(SEND) || fields.some(([key, value]) => RECIPIENT_KEY.test(key) && !isEmpty(value))) return 'event-invite';
    // The call does not show who is already invited, and a change mails them all.
    const silent = fields.some(([key, value]) => /notif|sendupdates/i.test(key) && /^none$/i.test(String(value)));
    if (!tokens.includes('create') && !tokens.includes('add') && !silent) return 'event-invite';
    return is(WRITE) ? null : 'unknown-tool';
  }
  if (tokens.includes('call') && tokens.includes('service')) return 'opaque-tool';
  if (is(SEND)) return 'send-outside';
  if (is(SHARE) || names(SHARE_OBJECT)) return 'share-publish';
  if (!drafting && ['create', 'add', 'post', 'write', 'schedule'].includes(verb) && names(MESSAGE_OBJECT)) return 'send-outside';
  if (!drafting && fields.some(([key, value]) => RECIPIENT_KEY.test(key) && !isEmpty(value))) return 'send-outside';
  if (is(OPAQUE)) return 'opaque-tool';
  return is(WRITE) ? null : 'unknown-tool';
};

/**
 * The rule that makes this call wait for the owner, or null when it may run as the session's mode allows. It reads
 * connector (MCP) calls, and shell commands that write to other people or open a repository. An unknown verb waits too.
 */
export const guardRule = (tool, input) => {
  const name = String(tool ?? '');
  if (name.toLowerCase() === 'bash') return shellRule(String(input?.command ?? ''));
  return name.startsWith('mcp__') ? connectorRule(name, input) : null;
};
