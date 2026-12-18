import fs from 'node:fs';
import path from 'node:path';
import { agyKeepsAccountApart, agyLogSizes, sharedSignInError } from './account-guard.js';
import { AgyProcess, DEFAULT_MODEL } from './agy-process.js';
import { probeAgyAutoMode } from './auto-mode.js';
import { AntigravityInstaller } from './installer.js';
import { AGY_FALLBACK_CATALOG, DEFAULT_ENTRY } from './model-catalog.js';
import { createModelCatalog, installedCliIdentity, modelCatalogMethods } from '../model-catalog.js';
import { AGY_ACCOUNT_HOME_ENV, AGY_TOKEN_FILE, agyAccountLaunch, resolveAgyExecutable, runAgy } from './platform.js';

// The Antigravity engine: runs Google's `agy` CLI in headless stream-json mode
// and maps its output to the engine events in ../DOCUMENTATION.md.

// `<slug>\t<display name>` lines of `agy models`; the heading and blank lines are skipped.
export const parseModelListing = (output) => output.split(/\r?\n/).flatMap((line) => {
  const trimmed = line.trim();
  const [id, ...label] = trimmed.split(/\s+/);
  const name = label.join(' ');
  if (!name || trimmed.endsWith(':') || !/^[\w.:/-]+$/.test(id)) return [];
  return [{ id, name }];
});

const listModels = async (run, env) => {
  const home = env?.[AGY_ACCOUNT_HOME_ENV];
  const sizes = home && agyLogSizes(home);
  const result = await run(['models'], { env });
  if (!result.error && home && !agyKeepsAccountApart(home, sizes)) throw sharedSignInError();
  return result;
};

/**
 * `agy models` lists nothing when no account is signed in, so a non-empty list
 * is the sign-in check. It works for Google sign-in and for GEMINI_API_KEY, and
 * unlike a print-mode command it never starts a sign-in flow. Its stderr is not
 * read, so nothing agy prints about the account reaches the response.
 * A named account is refused unless agy's own log shows it left the Keychain alone.
 */
export const getAgyAuthStatus = async ({ run = runAgy, env } = {}) => {
  const { exitCode, stdout, error } = await listModels(run, env);
  if (error) return { loggedIn: false, email: null, reason: 'agy_unavailable' };
  if (exitCode !== 0) return { loggedIn: false, email: null, reason: `agy models exited with code ${exitCode}` };
  if (parseModelListing(stdout).length === 0) return { loggedIn: false, email: null, reason: 'not_signed_in' };
  return { loggedIn: true, email: null };
};

/**
 * agy has no login subcommand: its terminal UI opens the sign-in when no
 * account is signed in, and Enter picks Google OAuth from the method list.
 * In an SSH session it waits for the terminal to answer a DA2 query first.
 */
const agyLoginProcess = ({ env } = {}) => ({
  command: resolveAgyExecutable().command,
  ...agyAccountLaunch([], env),
  prompts: [{ raw: /\x1b\[>c/, send: '\x1b[>0;276;0c' }, { match: /login method/i, send: '\r' }],
});

const logoutAgy = ({ env } = {}) => {
  const home = env?.[AGY_ACCOUNT_HOME_ENV];
  if (!home) throw new Error('Sign out of Antigravity by running /logout inside `agy`.');
  fs.rmSync(path.join(home, AGY_TOKEN_FILE), { force: true });
};

/**
 * What each mode lets headless agy do. A tool the mode does not allow is
 * refused without asking, and allow rules in agy's own settings.json apply in
 * every mode. Headless agy cannot ask, so a chat starts with every tool allowed.
 * - `default`: reads in the workspace; file edits and commands are refused.
 * - `accept-edits`: file edits too; commands still need an allow rule.
 * - `auto`: file edits and commands agy judges safe; irreversible actions are
 *   refused. agy 1.3.5 and later has it on Linux and macOS, and only for
 *   accounts that have it: any other account runs in `default` instead, so
 *   it is offered only once `probeAgyAutoMode` found it.
 * - `dangerously-skip-permissions`: every tool runs.
 * `plan` is left out because headless agy approves its own plan and goes on to edit.
 */
const PERMISSION_MODES = ['default', 'accept-edits', 'dangerously-skip-permissions'];
const PERMISSION_MODES_WITH_AUTO = ['default', 'accept-edits', 'auto', 'dangerously-skip-permissions'];

const AGY_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const UNKNOWN_LIMIT = { context: 0, output: 0 };
const EFFORT_SUFFIX = new RegExp(`-(${AGY_EFFORTS.join('|')})$`);

const groupAgyModels = (listing) => {
  const byBase = new Map();
  for (const { id, name } of listing) {
    const effort = id.match(EFFORT_SUFFIX)?.[1];
    const base = effort ? id.slice(0, -effort.length - 1) : id;
    const model = byBase.get(base) ?? { id: base, name: effort ? name.replace(/\s*\([^)]*\)$/, '') : name, efforts: [] };
    if (effort) model.efforts.push(effort);
    byBase.set(base, model);
  }
  return [...byBase.values()].map((model) => ({ ...model, efforts: AGY_EFFORTS.filter((effort) => model.efforts.includes(effort)) }));
};

export const readAgyModels = async ({ run = runAgy, env } = {}) => {
  const { exitCode, stdout, error } = await listModels(run, env);
  if (error) throw error;
  if (exitCode !== 0) throw new Error(`agy models exited with code ${exitCode}`);
  const models = groupAgyModels(parseModelListing(stdout));
  if (models.length === 0) throw new Error('agy listed no models: no account is signed in');
  return { models: [DEFAULT_ENTRY, ...models], defaultModel: DEFAULT_MODEL };
};

export const createAntigravityEngine = ({
  installer = new AntigravityInstaller(),
  authStatusProvider = getAgyAuthStatus,
  platform = process.platform,
  createAgyProcess = (options) => new AgyProcess(options),
  probeAutoMode = probeAgyAutoMode,
  readModels = readAgyModels,
  modelStore = null,
} = {}) => {
  const models = createModelCatalog({
    id: 'antigravity',
    read: () => readModels(),
    identify: () => installedCliIdentity(installer),
    fallback: AGY_FALLBACK_CATALOG,
    store: modelStore,
  });
  let autoModeAvailable = false;
  let autoModeProbe = null;

  const probeOnce = async () => {
    if (platform === 'win32') return;
    const auth = await authStatusProvider();
    if (auth?.loggedIn) autoModeAvailable = await probeAutoMode();
  };

  return {
    id: 'antigravity',
    displayName: 'Antigravity',
    providerID: 'google',
    ...modelCatalogMethods(models),
    readAccountModels: ({ env }) => readModels({ env }),
    limit: UNKNOWN_LIMIT,
    efforts: ['low', 'medium', 'high'],
    defaultEffort: 'medium',
    get permissionModes() {
      return autoModeAvailable ? PERMISSION_MODES_WITH_AUTO : PERMISSION_MODES;
    },
    startPermissionModeProbe: () => {
      autoModeProbe ??= probeOnce().catch(() => {});
      return autoModeProbe;
    },
    defaultPermissionMode: 'dangerously-skip-permissions',
    permissionModeTiers: {
      default: 'read',
      'accept-edits': 'edits',
      auto: 'auto',
      'dangerously-skip-permissions': 'full',
    },
    dangerousPermissionModes: ['dangerously-skip-permissions'],
    installer,
    auth: {
      status: authStatusProvider,
      loginProcess: agyLoginProcess,
      logout: logoutAgy,
      loginCommand: 'agy',
      logoutCommand: 'agy',
    },
    createProcess: createAgyProcess,
  };
};
