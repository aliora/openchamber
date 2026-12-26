import { maskSecrets } from './secret-mask.js';

const KIND_RULES = [
  [/^(bash|shell|command|exec)$/, 'command'],
  [/^(edit|write|patch|multiedit|apply_patch|notebookedit)$/, 'write'],
  [/^(read|list|glob|ls)$/, 'read'],
  [/^(grep|codesearch|search)$/, 'search'],
  [/^(webfetch|websearch|fetch)$/, 'web'],
  [/^(task|agent)$/, 'agent'],
];
const KIND_WORDS = {
  read: 'okuma',
  write: 'yazma',
  command: 'komut',
  search: 'arama',
  web: 'web',
  agent: 'ajan',
  other: 'araç',
  approval: 'onay',
};
const MAX_LABEL_LENGTH = 80;
const MAX_STEP_DETAIL_LENGTH = 48;

const CUT = '\0';
const PARENTHESES = /[$<>=]?\([^()]*\)/;
const COMMAND_PREFIX = /^(?:(?:\w+=\S*|sudo|env|exec|nohup|time|do|then|else|if|while|until|!)(?:\s+|$))*/;
const PROGRAM = /^[\w.~/+-]*\w$/;
const PROGRAM_PATH = /^[\w.~/+-]*\//;
const NOT_THE_WORK = /^(?:cd|export|set|source|for|case|done|fi|esac|sleep)(?:\s|$)/;
const PACKAGE_RUNNER = /^(?:(?:npx|bunx|uvx)|(?:pnpm|yarn|poetry|uv|bundle) (?:exec|run|dlx))\s+(?:-\S+\s+)*/;
const TEST_COMMAND = new RegExp(
  '^(?:(?:\\S*/)?(?:vitest|jest|pytest|phpunit|pest|rspec|mocha)\\b(?!\\.)' +
    '|playwright test\\b|python3? -m (?:pytest|unittest)\\b' +
    '|(?:npm|pnpm|yarn|bun)(?: run)? test(?:[:\\s]|$)|npm t(?:\\s|$)' +
    '|(?:cargo|go|flutter|dart|swift|make|composer|deno|mix|dotnet) test(?:\\s|$)|php artisan test\\b|node --test\\b)',
);
// Only the words of these programs are certain to be a command and not a value someone passed to it.
const SUBCOMMAND_PROGRAMS = /^(?:git|gh|docker|docker-compose|podman|kubectl|helm|npm|pnpm|yarn|bun|cargo|go|flutter|dart|swift|dotnet|composer|brew|apt|apt-get|pip3?|uv|poetry|systemctl|launchctl|make|terraform|php|xcrun)$/;
const NESTED_COMMAND = /^(?:run|compose|artisan)$/;
const COMMAND_WORD = /^[a-z][a-z:-]*$/;
const SCRIPT_RUNNERS = /^(?:python3?|node|bun|deno|php|ruby|bash|sh|zsh)$/;
const SCRIPT_FILE = /^[\w./~-]+\.(?:py|m?[jt]s|cjs|php|rb|sh)$/;

/** The activity row kind of an agent tool: read | write | command | search | web | agent | other. */
export const activityKind = (toolName) => {
  const tool = String(toolName ?? '').toLowerCase();
  return KIND_RULES.find(([pattern]) => pattern.test(tool))?.[1] ?? 'other';
};

const baseName = (file) => String(file ?? '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';

const hostOf = (url) => {
  try {
    return new URL(url).host;
  } catch {
    return String(url);
  }
};

const detailOf = (kind, toolName, input) => {
  const file = input.file_path ?? input.filePath ?? input.path;
  switch (kind) {
    case 'command':
      return String(input.command ?? '').split('\n')[0];
    case 'write':
    case 'read':
      return baseName(file ?? input.pattern);
    case 'search':
      return String(input.pattern ?? input.query ?? '');
    case 'web':
      return input.url ? hostOf(input.url) : String(input.query ?? '');
    case 'agent':
      return String(input.description ?? input.prompt ?? '');
    default:
      return /__phone$/.test(toolName) ? 'telefon' : String(toolName ?? '');
  }
};

const fitLabel = (text, maxLength = MAX_LABEL_LENGTH) => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > maxLength ? `${line.slice(0, maxLength - 1)}…` : line;
};

/** One screen line, never spoken: "Pi5 · komut · journalctl -u gate". */
export const activityLabel = ({ hostLabel, kind, toolName, input }) => {
  const detail = detailOf(kind === 'approval' ? activityKind(toolName) : kind, toolName, input ?? {});
  const parts = [hostLabel, KIND_WORDS[kind] ?? KIND_WORDS.other, detail].filter(Boolean);
  return fitLabel(maskSecrets(parts.join(' · ')));
};

/**
 * The commands of a shell line, without what only surrounds them (variables, `cd`, `sudo`, loops). Quoted text,
 * substitutions and here-documents are data, so they are cut out first; a line that cannot be cut cleanly has none.
 */
const shellCommands = (line) => {
  let code = line
    .split('<<')[0]
    .replace(/\\\n/g, ' ')
    .replace(/"(?:\\[\s\S]|[^"\\])*"|'[^']*'/g, CUT)
    .replace(/\\./g, CUT);
  while (PARENTHESES.test(code)) code = code.replace(PARENTHESES, CUT);
  if (/["'`()]/.test(code)) return [];
  return code
    .split(/&&|\|\||[;|\n]/)
    .map((part) => part.trim().replace(COMMAND_PREFIX, '').replace(/\s+/g, ' '))
    .filter((command) => PROGRAM.test(command.split(' ')[0]) && !NOT_THE_WORK.test(command));
};

/**
 * The program and its subcommand, never its arguments: a password can stand there in more forms than any
 * mask knows (`-u me:pw`, `sshpass -p pw`).
 */
const commandName = (command) => {
  const [program, second, third] = command.split(' ');
  const name = baseName(program);
  if (SCRIPT_RUNNERS.test(name) && SCRIPT_FILE.test(second ?? '')) return `${name} ${baseName(second)}`;
  if (!SUBCOMMAND_PROGRAMS.test(name) || !COMMAND_WORD.test(second ?? '')) return name;
  return NESTED_COMMAND.test(second) && COMMAND_WORD.test(third ?? '') ? `${name} ${second} ${third}` : `${name} ${second}`;
};

const commandStep = (line) => {
  const commands = shellCommands(line);
  if (commands.some((command) => TEST_COMMAND.test(command.replace(PACKAGE_RUNNER, '')))) return { kind: 'test', detail: '' };
  return commands.length > 0 ? { kind: 'command', detail: fitLabel(maskSecrets(commandName(commands[0])), MAX_STEP_DETAIL_LENGTH) } : null;
};

/**
 * What a job is doing, for its card: `{kind, detail}`, which each client words in its own language. The kinds are
 * those of `activityKind` and `test`. Null when the call does not say what it works on.
 */
export const jobStep = (toolName, input) => {
  const kind = activityKind(toolName);
  if (kind === 'command') return commandStep(String(input.command ?? ''));
  const detail = detailOf(kind, toolName, input);
  const looksUp = (kind === 'web' && !input.url) || (kind === 'read' && !(input.file_path ?? input.filePath ?? input.path));
  const shown = kind === 'other' ? detail.split('__').pop() : detail;
  const fitted = fitLabel(maskSecrets(shown), MAX_STEP_DETAIL_LENGTH);
  return fitted ? { kind: looksUp ? 'search' : kind, detail: fitted } : null;
};

const HOUSEKEEPING_TOOL = /^(?:toolsearch|todowrite|todoread|skill|exitplanmode|enterplanmode|askuserquestion)$/;
const GIT = /^git(?: (?:-C \S+|-\S+))* /;
const COMMAND_TEXTS = [
  [new RegExp(`${GIT.source}(?:status|log|diff|show|blame|branch)\\b`), 'Değişikliklere bakıyor'],
  [new RegExp(`${GIT.source}push\\b`), 'Değişiklikleri gönderiyor'],
  [new RegExp(`${GIT.source}(?:commit|add)\\b`), 'Değişiklikleri kaydediyor'],
  [new RegExp(`${GIT.source}(?:fetch|pull|clone|merge)\\b`), 'Değişiklikleri alıyor'],
  [/^(?:df|du|diskutil)\b/, 'Disk alanına bakıyor'],
  [/^(?:journalctl|tail|log)\b/, 'Kayıtlara bakıyor'],
  [/^(?:npm|pnpm|yarn|bun|npx|bunx|cargo|go|flutter|make|swift|docker|vite|tsc|xcodebuild)\b.*\bbuild\b|^(?:xcodebuild|make|tsc|vite)\b/, 'Derliyor'],
  [/^(?:systemctl|service|launchctl|docker|pm2)(?: \S+)*? (?:restart|start|kickstart)\b/, 'Servisi yeniden başlatıyor'],
  [/^(?:systemctl|service|launchctl|docker|pm2)\b/, 'Servislere bakıyor'],
  [/^(?:ps|top|htop|pgrep|lsof|free|uptime|vm_stat)\b/, 'Çalışan süreçlere bakıyor'],
  [/^(?:curl|wget|ping|nc|dig|tailscale)\b/, 'Bağlantıyı deniyor'],
  [/^(?:scp|rsync|cp|mv)\b/, 'Dosya kopyalıyor'],
  [/^(?:ls|find|cat|head|sed|stat|wc|tree|file)\b/, 'Dosyalara bakıyor'],
  [/^(?:grep|rg|ag)\b/, 'Dosyalarda arıyor'],
  [/^(?:npm|pnpm|yarn|bun|pip3?|composer|brew|apt|apt-get|uv)(?: \S+)? (?:install|add|ci|i)\b/, 'Paketleri kuruyor'],
];
const SSH_OPTION_WITH_VALUE = /^-[bcDEeFIiJLlmOopQRSWw]$/;

const sshText = (command, hosts) => {
  const words = command.split(' ').slice(1);
  const target = words.find((word, index) => !word.startsWith('-') && !SSH_OPTION_WITH_VALUE.test(words[index - 1] ?? ''));
  const name = target?.split('@').pop().toLowerCase();
  const host = hosts.find(({ id, label }) => [id, label].some((known) => known.toLowerCase() === name));
  return host ? `${host.label} makinesine bağlanıyor` : 'Başka bir makineye bağlanıyor';
};

const commandText = (line, hosts) => {
  const commands = shellCommands(line).map((command) => command.replace(PROGRAM_PATH, ''));
  if (commands.some((command) => TEST_COMMAND.test(command.replace(PACKAGE_RUNNER, '')))) return 'Testleri çalıştırıyor';
  const remote = commands.find((command) => /^ssh /.test(command));
  if (remote) return sshText(remote, hosts);
  for (const command of commands) {
    const known = COMMAND_TEXTS.find(([pattern]) => pattern.test(command));
    if (known) return known[1];
  }
  return 'Komut çalıştırıyor';
};

const toolText = (toolName, input) => {
  const tool = String(toolName ?? '').split('__').pop();
  if (HOUSEKEEPING_TOOL.test(tool.toLowerCase())) return null;
  if (tool === 'openchamber_render') return 'Sayfa çiziyor';
  if (tool === 'openchamber_web') return 'Tarayıcıda bakıyor';
  if (tool === 'openchamber' && input.action === 'session.create') return 'Alt oturum açıyor';
  if (tool === 'openchamber' && input.action === 'session.send') return 'Oturuma yazıyor';
  if (tool === 'openchamber') return 'Oturumlara bakıyor';
  return 'Araç kullanıyor';
};

/**
 * What a tool call does, as a plain Turkish line for a client that shows the steps of Vega's work. A shell command
 * is named by what its program does, never by its words; null for a call the user has no use for.
 */
export const stepText = (toolName, input, hosts) => {
  const kind = activityKind(toolName);
  if (kind === 'command') return commandText(String(input.command ?? ''), hosts);
  if (kind === 'other') return toolText(toolName, input);
  const step = jobStep(toolName, input);
  if (kind === 'web') return input.url ? `${step.detail} sayfasına bakıyor` : "Web'de arıyor";
  if (kind === 'search' || step?.kind === 'search') return 'Dosyalarda arıyor';
  if (kind === 'agent') return step ? `Yardımcı çalıştırıyor: ${step.detail}` : 'Yardımcı çalıştırıyor';
  if (!step) return kind === 'write' ? 'Dosya düzenliyor' : 'Dosyalara bakıyor';
  return `${step.detail} dosyasını ${kind === 'write' ? 'düzenliyor' : 'okuyor'}`;
};
