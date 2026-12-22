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

const fitLabel = (text) => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > MAX_LABEL_LENGTH ? `${line.slice(0, MAX_LABEL_LENGTH - 1)}…` : line;
};

/** One screen line, never spoken: "Pi5 · komut · journalctl -u gate". */
export const activityLabel = ({ hostLabel, kind, toolName, input }) => {
  const detail = detailOf(kind === 'approval' ? activityKind(toolName) : kind, toolName, input ?? {});
  const parts = [hostLabel, KIND_WORDS[kind] ?? KIND_WORDS.other, detail].filter(Boolean);
  return fitLabel(maskSecrets(parts.join(' · ')));
};
