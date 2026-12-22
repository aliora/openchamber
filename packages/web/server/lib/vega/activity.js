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
      return String(toolName ?? '');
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
