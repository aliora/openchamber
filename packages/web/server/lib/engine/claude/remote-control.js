import crypto from 'node:crypto';
import { spawn as spawnProcess, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { cliNeedsShell, runCli, shellCommand } from '../cli-platform.js';
import { resolveClaudeExecutable } from './platform.js';


const LOG_LINES = 40;
const BACKOFF_INITIAL_MS = 1_000;
const BACKOFF_MAX_MS = 60_000;
const STABLE_RUN_MS = 60_000;
const STOP_GRACE_MS = 5_000;
const CONSENT_PROMPT = 'Enable Remote Control? (y/n)';

const settingSchema = z.object({
  enabled: z.boolean(),
  accountId: z.string().min(1).max(64),
  directory: z.string().min(1).max(4096).nullable(),
}).strict();

export const DEFAULT_REMOTE_CONTROL_SETTING = Object.freeze({ enabled: false, accountId: 'default', directory: null });

const BLOCKING_OUTPUT = [
  { reason: 'org-policy', pattern: /disabled by your organization's policy/i },
  { reason: 'signed-out', pattern: /must be logged in to use Remote Control|only available with claude\.ai subscriptions/i },
  { reason: 'untrusted-folder', pattern: /Workspace not trusted/i },
  { reason: 'no-consent', pattern: /"Enable Remote Control\?" got no answer/i },
];

const stripAnsi = (text) => text.replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '').replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\r/g, '');

export class RemoteControlError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

/** Reads and writes the switch, the account and the folder in one JSON file per host. */
export const createRemoteControlSettingFile = (file) => ({
  read() {
    try { return settingSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8'))); }
    catch { return { ...DEFAULT_REMOTE_CONTROL_SETTING }; }
  },
  save(setting) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const temporary = `${file}.${crypto.randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temporary, JSON.stringify(setting, null, 2), { mode: 0o600 });
      fs.renameSync(temporary, file);
    } finally { fs.rmSync(temporary, { force: true }); }
  },
});

const spawnRemoteControl = ({ cwd, env }) => {
  const resolved = resolveClaudeExecutable({ env });
  const shell = cliNeedsShell(resolved);
  return spawnProcess(shellCommand(resolved.command, shell), ['remote-control'], {
    cwd, env, shell, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
  });
};

const killTree = (pid, { platform = process.platform, force = false } = {}) => {
  if (!pid) return;
  if (platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, timeout: 3000 });
    return;
  }
  try { process.kill(pid, force ? 'SIGKILL' : 'SIGTERM'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
};

const commandLineOf = (pid, platform = process.platform) => {
  const result = platform === 'win32'
    ? spawnSync('powershell.exe', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${Number(pid)}").CommandLine`], { encoding: 'utf8', windowsHide: true, timeout: 5000 })
    : spawnSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8', timeout: 3000 });
  return result.status === 0 ? (result.stdout || '').trim() : '';
};

/** A process a previous server started and could not stop, if it is still running. */
export const createLeftoverGuard = (file, { readCommandLine = commandLineOf, kill = killTree } = {}) => ({
  record(pid) {
    fs.writeFileSync(file, String(pid), { mode: 0o600 });
  },
  clear() { fs.rmSync(file, { force: true }); },
  stopLeftover() {
    const pid = Number.parseInt(fs.readFileSync(file, { encoding: 'utf8', flag: 'a+' }), 10);
    fs.rmSync(file, { force: true });
    if (!Number.isInteger(pid) || pid <= 0) return false;
    const commandLine = readCommandLine(pid);
    if (!/claude/i.test(commandLine) || !/remote-control/.test(commandLine)) return false;
    kill(pid);
    return true;
  },
});

const defaultHelpProbe = async (env) => {
  const result = await runCli(resolveClaudeExecutable({ env }), ['remote-control', '--help'], { env, timeoutMs: 10_000 });
  return `${result.stdout}${result.stderr}`;
};

/**
 * The managed `claude remote-control` process of one host.
 *
 * `accounts` resolves the pinned account to its environment. `detect` and
 * `authStatus` are the Claude engine's own install and sign-in checks.
 */
export const createRemoteControl = ({
  setting,
  accounts,
  detect,
  authStatus,
  readSettings = async () => null,
  spawn = spawnRemoteControl,
  stopChild = (child, { force = false } = {}) => killTree(child.pid, { force }),
  probeHelp = defaultHelpProbe,
  leftover = null,
  homeDir = os.homedir(),
  directoryExists = (directory) => fs.statSync(directory, { throwIfNoEntry: false })?.isDirectory() === true,
  timers = { setTimeout, clearTimeout },
  now = Date.now,
  backoff = { initialMs: BACKOFF_INITIAL_MS, maxMs: BACKOFF_MAX_MS, stableMs: STABLE_RUN_MS, stopGraceMs: STOP_GRACE_MS },
  logger = console,
} = {}) => {
  let child = null;
  let state = 'stopped';
  let reason = null;
  let log = [];
  let account = null;
  let directory = null;
  let environmentUrl = null;
  let startedAt = null;
  let restarts = 0;
  let failures = 0;
  let restartTimer = null;
  let nextRestartAt = null;
  let generation = 0;
  let pending = Promise.resolve();

  const appendLog = (text) => {
    const lines = stripAnsi(text).split('\n').map((line) => line.trimEnd()).filter(Boolean);
    const fresh = lines.filter((line) => !log.includes(line));
    if (!fresh.length) return;
    log = [...log, ...fresh].slice(-LOG_LINES);
  };

  const clearRestart = () => {
    if (restartTimer) timers.clearTimeout(restartTimer);
    restartTimer = null;
    nextRestartAt = null;
  };

  const resolveDirectory = async (chosen) => {
    if (chosen) return chosen;
    const settings = await readSettings();
    const projects = Array.isArray(settings?.projects) ? settings.projects : [];
    const project = projects.find((entry) => entry?.id === settings?.defaultProjectId) ?? projects[0];
    return typeof project?.path === 'string' && project.path ? project.path : homeDir;
  };

  const block = (why, message) => {
    state = 'blocked';
    reason = why;
    if (message) appendLog(message);
  };

  const scheduleRestart = (launch) => {
    const delay = Math.min(backoff.maxMs, backoff.initialMs * 2 ** failures);
    failures += 1;
    state = 'restarting';
    nextRestartAt = now() + delay;
    restartTimer = timers.setTimeout(() => {
      restartTimer = null;
      nextRestartAt = null;
      if (launch !== generation) return;
      restarts += 1;
      void serial(() => launch === generation ? launchProcess() : undefined).catch((error) => appendLog(error.message));
    }, delay);
  };

  const watch = (spawned, launch) => {
    let output = '';
    let answered = false;
    const onData = (chunk) => {
      if (launch !== generation) return;
      const text = stripAnsi(chunk.toString());
      output = `${output}${text}`.slice(-4096);
      appendLog(text);
      environmentUrl = output.match(/https:\/\/claude\.ai\/code\?environment=\S+/)?.[0] ?? environmentUrl;
      if (/Serving |Connected/.test(text)) state = 'running';
      if (!answered && output.includes(CONSENT_PROMPT)) {
        answered = true;
        spawned.stdin?.write('y\n');
      }
    };
    spawned.stdout?.on('data', onData);
    spawned.stderr?.on('data', onData);
    spawned.on('error', (error) => {
      if (launch !== generation) return;
      appendLog(error.message);
      if (spawned.pid) return;
      child = null;
      leftover?.clear();
      scheduleRestart(launch);
    });
    spawned.on('exit', (code, signal) => {
      if (launch !== generation) return;
      child = null;
      leftover?.clear();
      appendLog(`remote-control exited (${signal ?? `code ${code}`})`);
      const blocking = BLOCKING_OUTPUT.find(({ pattern }) => pattern.test(output));
      if (blocking) return block(blocking.reason);
      if (startedAt !== null && now() - startedAt >= backoff.stableMs) failures = 0;
      startedAt = null;
      scheduleRestart(launch);
    });
  };

  const preflight = async (current) => {
    const installation = await detect();
    if (!installation?.installed) return block('cli-missing');
    let env;
    try {
      account = accounts.resolve('claude', current.accountId);
      env = accounts.environment('claude', account.id);
    } catch (error) {
      account = null;
      return block('account-invalid', error.message);
    }
    const auth = await authStatus({ env, isolated: account.id !== 'default' || Boolean(env.CLAUDE_CONFIG_DIR) });
    account = { ...account, email: auth?.email ?? null };
    if (!auth?.loggedIn) return block('signed-out');
    if (!/--spawn/.test(await probeHelp(env))) return block('cli-too-old');
    directory = await resolveDirectory(current.directory);
    if (!directoryExists(directory)) return block('folder-missing');
    if (path.resolve(directory) === path.resolve(homeDir)) return block('home-folder');
    return env;
  };

  const launchProcess = async () => {
    const launch = ++generation;
    const current = setting.read();
    if (!current.enabled) return;
    state = 'starting';
    reason = null;
    environmentUrl = null;
    const env = await preflight(current);
    if (!env || launch !== generation) return;
    try {
      const spawned = spawn({ cwd: directory, env });
      child = spawned;
      startedAt = now();
      if (spawned.pid) leftover?.record(spawned.pid);
      watch(spawned, launch);
    } catch (error) {
      appendLog(error.message);
      scheduleRestart(launch);
    }
  };

  const stopProcess = async () => {
    generation += 1;
    clearRestart();
    const running = child;
    child = null;
    startedAt = null;
    failures = 0;
    state = 'stopped';
    reason = null;
    environmentUrl = null;
    if (!running || running.exitCode != null || running.signalCode != null) return;
    const stop = (force) => {
      try { stopChild(running, { force }); } catch (error) { logger.warn?.(`[remote-control] stop failed: ${error.message}`); }
    };
    await new Promise((resolve) => {
      const timer = timers.setTimeout(() => { stop(true); resolve(); }, backoff.stopGraceMs);
      running.once('exit', () => { timers.clearTimeout(timer); resolve(); });
      stop(false);
    });
    leftover?.clear();
  };

  const serial = (operation) => {
    const result = pending.then(operation);
    pending = result.catch(() => {});
    return result;
  };

  const describe = () => {
    const current = setting.read();
    return {
      enabled: current.enabled,
      accountId: current.accountId,
      directory: current.directory,
      effectiveDirectory: directory,
      state,
      reason,
      pid: child?.pid ?? null,
      startedAt,
      restarts,
      nextRestartAt,
      account,
      environmentUrl,
      log,
    };
  };

  return {
    describe,
    start: () => serial(async () => {
      if (leftover?.stopLeftover()) appendLog('Stopped a remote-control process a previous server left running.');
      if (setting.read().enabled) await launchProcess();
    }),
    update: (change) => serial(async () => {
      const current = setting.read();
      const next = settingSchema.safeParse({ ...current, ...change });
      if (!next.success) throw new RemoteControlError('Invalid Remote Control setting');
      if (next.data.directory !== null && !path.isAbsolute(next.data.directory)) throw new RemoteControlError('The folder must be an absolute path');
      accounts.resolve('claude', next.data.accountId);
      setting.save(next.data);
      const relaunch = next.data.enabled && (!child || current.accountId !== next.data.accountId || current.directory !== next.data.directory || !current.enabled);
      if (!next.data.enabled || relaunch) await stopProcess();
      if (relaunch) {
        restarts = 0;
        log = [];
        await launchProcess();
      }
      return describe();
    }),
    restart: () => serial(async () => {
      await stopProcess();
      log = [];
      await launchProcess();
      return describe();
    }),
    shutdown: () => serial(stopProcess),
  };
};

/** The CLI keeps folder trust in `.claude.json` of the profile; the home folder is never trusted. */
export const trustFolder = ({ configDir, directory, homeDir = os.homedir() }) => {
  const resolved = path.resolve(directory);
  if (resolved === path.resolve(homeDir)) throw new RemoteControlError('Claude Code never trusts the home folder. Pick a project folder.', 409);
  const file = path.join(configDir, '.claude.json');
  const data = JSON.parse(fs.readFileSync(file, { encoding: 'utf8', flag: 'a+' }) || '{}');
  const projects = data.projects && typeof data.projects === 'object' ? data.projects : {};
  data.projects = { ...projects, [resolved]: { ...projects[resolved], hasTrustDialogAccepted: true } };
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(data, null, 2), { mode: 0o600 });
    fs.renameSync(temporary, file);
  } finally { fs.rmSync(temporary, { force: true }); }
};
