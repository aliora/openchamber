import { activityKind } from './activity.js';

// What one answer may weigh on the line, its envelope included.
const PAGE_BYTES = 63 * 1024;
const PREVIEW_LINES = 12;
const MAX_PREVIEW_CHARS = 300;
const HUNK = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/;
const FINISHED = new Set(['completed', 'error']);
// Colours and cursor moves of a terminal; they would also split a key in two before a mask sees it.
const TERMINAL_CODES = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\))/g;
const OPENCHAMBER_TOOL = /(?:^|__)openchamber$/;
const CHILD_ACTIONS = new Set(['session.create', 'session.fork', 'session.send']);

/** What a model filled into a call, when it is the text it should be. */
const written = (value) => (typeof value === 'string' ? value : undefined);

const linesOf = (text) => {
  const lines = String(text).split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
};

/** Two versions of one passage, with the lines they share at both ends shown once. */
const replaced = (before, after) => {
  const [removed, added] = [linesOf(before), linesOf(after)];
  const shortest = Math.min(removed.length, added.length);
  let start = 0;
  while (start < shortest && removed[start] === added[start]) start += 1;
  let end = 0;
  while (end < shortest - start && removed.at(-1 - end) === added.at(-1 - end)) end += 1;
  return [
    ...removed.slice(0, start).map((line) => ` ${line}`),
    ...removed.slice(start, removed.length - end).map((line) => `-${line}`),
    ...added.slice(start, added.length - end).map((line) => `+${line}`),
    ...removed.slice(removed.length - end).map((line) => ` ${line}`),
  ];
};

/** The lines of a patch without its headers; an empty line parts two hunks. */
const patchLines = (patch) => {
  const lines = [];
  let isInHunk = false;
  for (const line of linesOf(patch ?? '')) {
    if (HUNK.test(line)) {
      if (lines.length > 0) lines.push('');
      isInHunk = true;
    } else if (isInHunk && /^[-+ ]/.test(line)) lines.push(line);
    else if (/^(?:diff |Index: )/.test(line)) isInHunk = false;
  }
  return lines;
};

/** What a call changed, by file. Claude's own edits come without a patch, so theirs is made from what it was asked to write. */
const rawDiffs = ({ name, state = {} }) => {
  const { metadata, input } = state;
  if (Array.isArray(metadata?.files) && metadata.files.some((file) => file?.patch)) {
    return metadata.files.filter((file) => file?.patch).map((file) => ({ file: String(file.file ?? ''), lines: patchLines(file.patch) }));
  }
  const file = input?.file_path ?? input?.filePath ?? input?.path;
  if (!file || activityKind(name) !== 'write') return [];
  const edits = Array.isArray(input.edits) ? input.edits : [input];
  const lines = edits.flatMap((edit, index) => {
    const [before, after] = [written(edit?.old_string ?? edit?.oldString), written(edit?.new_string ?? edit?.newString)];
    if (before === undefined || after === undefined) return [];
    return [...(index > 0 ? [''] : []), ...replaced(before, after)];
  });
  const content = written(input.content);
  if (lines.length === 0 && content !== undefined) lines.push(...linesOf(content).map((line) => `+${line}`));
  return lines.length > 0 ? [{ file: String(file), lines }] : [];
};

/** The words are masked without the mark before each line, which a mask could take for a part of them. */
const maskLines = (lines, mask) => {
  const words = mask(lines.map((line) => line.slice(1)).join('\n')).split('\n');
  return lines.map((line, index) => line.slice(0, 1) + (words[index] ?? ''));
};

const diffsOf = (item, mask) => (item.state?.status === 'error' ? [] : rawDiffs(item).map(({ file, lines }) => ({ file, lines: maskLines(lines, mask) })));

const outputOf = ({ state = {} }) => {
  const text = (state.content ?? []).map((part) => part?.text ?? '').filter(Boolean).join('\n');
  const reason = state.error?.message ?? '';
  return (text.includes(reason) ? text : [reason, text].filter(Boolean).join('\n')).replace(TERMINAL_CODES, '');
};

/** The session a call started or wrote to: OpenCode names it with the call, OpenChamber's own tool in its answer. */
const childOf = (item) => {
  const { metadata, input } = item.state ?? {};
  const named = metadata?.sessionID ?? metadata?.sessionId;
  if (named) return String(named);
  if (activityKind(item.name) === 'agent') return input?.sessionID ? String(input.sessionID) : undefined;
  if (!OPENCHAMBER_TOOL.test(item.name ?? '') || !CHILD_ACTIONS.has(input?.action)) return undefined;
  return /"sessionId"\s*:\s*"([\w-]+)"/.exec(outputOf(item))?.[1] ?? input.parameters?.sessionId;
};

const previewOf = ({ file, lines }) => ({
  file: file.split(/[\\/]/).at(-1),
  additions: lines.filter((line) => line.startsWith('+')).length,
  deletions: lines.filter((line) => line.startsWith('-')).length,
  lines: lines.slice(0, PREVIEW_LINES).map((line) => line.slice(0, MAX_PREVIEW_CHARS)),
  count: lines.length,
});

const commandOf = ({ state }) => written(state?.input?.command) ?? '';

/**
 * One tool call as a row of the chat; null for a call the user has no use for. What it printed is never in it, only
 * that there is something to ask for.
 */
export function stepRow(item, messageId, describe) {
  const input = item.state?.input;
  const text = describe.step(item.name, input instanceof Object ? input : {});
  if (!text) return null;
  const status = item.state?.status;
  const row = { id: item.id, messageId, kind: activityKind(item.name), text, status: status === 'error' ? 'error' : FINISHED.has(status) ? 'done' : 'running' };
  if (item.time?.completed > item.time?.created && row.status !== 'running') row.seconds = Math.round((item.time.completed - item.time.created) / 1000);
  if (outputOf(item) || commandOf(item)) row.hasOutput = true;
  const diffs = diffsOf(item, describe.prompt).map(previewOf);
  if (diffs.length > 0) row.diffs = diffs;
  const child = childOf(item);
  if (child) row.child = child;
  const activity = item.state?.metadata?.activity;
  if (activity && row.status === 'running') row.note = describe.prompt(String(activity));
  return row;
}

/** A page of at most 64 KB as it goes over the line; it ends at a line's end where it can, and never inside a letter. */
export function pageOf(text, from = 0) {
  const start = Number.isSafeInteger(from) && from > 0 ? Math.min(from, text.length) : 0;
  let end = Math.min(text.length, start + PAGE_BYTES);
  for (;;) {
    const bytes = Buffer.byteLength(JSON.stringify(text.slice(start, end)));
    if (bytes <= PAGE_BYTES) break;
    end = start + Math.floor(((end - start) * PAGE_BYTES * 0.98) / bytes);
  }
  if (end === text.length) return { text: text.slice(start), next: null };
  if (/[\ud800-\udbff]/.test(text[end - 1])) end -= 1;
  const lineEnd = text.lastIndexOf('\n', end - 1) + 1;
  if (lineEnd > start + (end - start) / 2) end = lineEnd;
  return { text: text.slice(start, end), next: end };
}

/** What a step printed, or what it changed in one of its files, a page at a time. Masked as a whole, so no page shows half of a secret. */
export function stepDetail(item, { part, file = 0, from }, mask) {
  if (part === 'diff') {
    const diff = diffsOf(item, mask)[file];
    return diff ? { path: diff.file, ...pageOf(diff.lines.join('\n'), from) } : null;
  }
  return { command: mask(commandOf(item)), ...pageOf(mask(outputOf(item)), from) };
}
