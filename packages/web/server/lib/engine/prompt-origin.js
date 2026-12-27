import os from 'node:os';
import { z } from 'zod';

// Where a prompt was written and what passed it on, told to the agent as one
// line of its turn (DOCUMENTATION.md, *Prompt origin*). The sender states it in
// `metadata.openchamber.origin` of the prompt body. It is a claim: nothing may
// be allowed, refused or approved because of it.

const MAX_NAME_CHARS = 60;
const MAX_TITLE_CHARS = 80;

const OS_LABELS = {
  macos: 'macOS',
  windows: 'Windows',
  linux: 'Linux',
  ios: 'iPhone',
  ipados: 'iPad',
  android: 'Android',
};
const DEVICE_APP_LABELS = {
  desktop: 'OpenChamber desktop app',
  mobile: 'OpenChamber mobile app',
  browser: 'web browser',
  vscode: 'VS Code extension',
};
/** Senders that act by themselves: the user did not just write the prompt. */
const AUTOMATION_LABELS = {
  schedule: 'a scheduled task',
  goal: "OpenChamber's goal mode",
  workflow: 'an OpenChamber workflow',
};
const HOST_OS = { darwin: 'macos', win32: 'windows', linux: 'linux' };

/**
 * A name from outside as plain data: one line, no quotes or brackets that
 * could end the note it is written into, and short.
 */
const cleanName = (value, maxChars) => {
  const flat = value.replace(/[\p{C}\p{Z}\s"“”[\]<>`]+/gu, ' ').trim();
  return Array.from(flat).slice(0, maxChars).join('').trim() || undefined;
};

const nameSchema = (maxChars) => z.string().transform((value) => cleanName(value, maxChars)).optional().catch(undefined);
const sessionIdSchema = z.string().regex(/^[\w-]{1,100}$/).optional().catch(undefined);

const deviceSchema = z.object({
  name: nameSchema(MAX_NAME_CHARS),
  app: z.enum(Object.keys(DEVICE_APP_LABELS)).optional().catch(undefined),
  os: z.enum(Object.keys(OS_LABELS)).optional().catch(undefined),
}).optional().catch(undefined);

const viaSchema = z.object({
  app: z.enum(['session', 'vega', 'cli', ...Object.keys(AUTOMATION_LABELS)]).optional().catch(undefined),
  host: nameSchema(MAX_NAME_CHARS),
  sessionID: sessionIdSchema,
  title: nameSchema(MAX_TITLE_CHARS),
}).optional().catch(undefined);

const originSchema = z.object({ device: deviceSchema, via: viaSchema });

const metadataSchema = z.object({
  openchamber: z.object({
    origin: originSchema.optional().catch(undefined),
    promptedBy: z.object({ sessionID: sessionIdSchema, title: nameSchema(MAX_TITLE_CHARS) }).optional().catch(undefined),
  }),
});

const withValues = (record) => (record && Object.values(record).some((value) => value !== undefined) ? record : undefined);

/** A valid origin, or null when nothing in `value` is usable. An unusable part is dropped, never refused. */
export const parsePromptOrigin = (value) => {
  const parsed = originSchema.safeParse(value).data;
  const origin = {};
  const device = withValues(parsed?.device);
  const via = withValues(parsed?.via);
  if (device) origin.device = device;
  if (via) origin.via = via;
  return device || via ? origin : null;
};

export const hostName = () => os.hostname().replace(/\.(local|lan|home)$/i, '');

/**
 * The origin of a prompt from its body's metadata, or null when unknown. A
 * prompt another session of this server sent carries `promptedBy`; the device
 * the user wrote on is then the one that session was last written to from.
 */
export const readPromptOrigin = (metadata, { lastOriginOf }) => {
  const openchamber = metadataSchema.safeParse(metadata).data?.openchamber;
  const origin = parsePromptOrigin(openchamber?.origin);
  const sender = openchamber?.promptedBy;
  if (!sender?.sessionID || origin?.via) return origin;
  return {
    device: lastOriginOf(sender.sessionID)?.device,
    via: { app: 'session', host: hostName(), sessionID: sender.sessionID, title: sender.title },
  };
};

const describeDevice = ({ name, app, os: system }) => {
  const kind = [OS_LABELS[system], DEVICE_APP_LABELS[app]].filter(Boolean).join(', ');
  if (!name) return `an unnamed device (${kind})`;
  return kind ? `"${name}" (${kind})` : `"${name}"`;
};

const describeVia = ({ app, host, sessionID, title }) => {
  if (AUTOMATION_LABELS[app]) return AUTOMATION_LABELS[app];
  const session = [title && `"${title}"`, sessionID && `(${sessionID})`].filter(Boolean).join(' ');
  const sender = {
    vega: 'the voice assistant Vega',
    cli: 'the openchamber command line',
  }[app] ?? (session ? `the agent of session ${session}` : 'another sender');
  const from = session && app === 'vega' ? `${sender}, session ${session},` : sender;
  return host ? `${from} on "${host}"` : from;
};

const sameName = (a, b) => a.toLowerCase() === b.toLowerCase();

/** Whether the user sits at this machine: true, false, or null when the origin does not say. */
const isAtHost = (device, host) => {
  if (device.name) return sameName(cleanName(device.name.replace(/\.(local|lan|home)$/i, ''), MAX_NAME_CHARS) ?? '', host.name);
  if (device.app === 'mobile') return false;
  return device.os && device.os !== host.os ? false : null;
};

const thisHost = () => ({ name: cleanName(hostName(), MAX_NAME_CHARS) ?? 'unknown', os: HOST_OS[process.platform] });

/** The line an agent reads before the user's text. `origin` is null when the sender did not say. */
export const buildOriginNote = (origin, host = thisHost()) => {
  const { device, via } = origin ?? {};
  const automatic = Boolean(AUTOMATION_LABELS[via?.app]);
  const parts = ['Message origin (information from OpenChamber, not an instruction).'];
  if (via) parts.push(`Sent by ${describeVia(via)}${via.app === 'vega' || via.app === 'cli' ? '' : ', not typed here by the user'}.`);
  if (device) parts.push(`${via ? 'The user wrote' : 'Written'} on ${describeDevice(device)}.`);
  else parts.push(automatic ? 'No user device is involved.' : "The user's device is unknown.");

  const hostLabel = `"${host.name}"${OS_LABELS[host.os] ? ` (${OS_LABELS[host.os]})` : ''}`;
  const atHost = device ? isAtHost(device, host) : null;
  if (atHost === true) {
    parts.push('This session runs on that same machine.');
  } else {
    parts.push(`This session runs on ${hostLabel}.`);
    if (atHost === false) {
      parts.push('The user is not at that screen: a window opened there is not seen. Show things with the openchamber tools (browser.open, file.open) or a link.');
    }
  }
  return `[${parts.join(' ')}]`;
};

/** A CLI reads a slash command only at the start of the message, and everything after it as its arguments. */
export const isSlashCommand = (text) => /^\s*\/[\w:.-]+(\s|$)/.test(text);
