import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inAgentScope } from '../agent-scope.js';
import { runCli } from '../cli-platform.js';

// Finding, starting and stopping the `agy` binary. The official installer puts
// a native executable at ~/.local/bin/agy on macOS and Linux and at
// %LOCALAPPDATA%\agy\bin\agy.exe on Windows. It is never a .cmd wrapper, so
// agy always starts without a shell.

const OUTPUT_LIMIT = 1024 * 1024;

export const AGY_ACCOUNT_HOME_ENV = 'OPENCHAMBER_AGY_ACCOUNT_HOME';
export const AGY_TOKEN_FILE = 'jetski-standalone-oauth-token';

/**
 * agy keeps a Google sign-in in one fixed macOS Keychain item, shared by every
 * agy on the account. `AGY_CLI_FORCE_FILE_TOKEN_STORAGE` (agy 1.5.17; not in
 * 1.5.13) or, before 1.5.16, an SSH session keeps the token in a file inside its
 * data directory instead, and `--app_data_dir` (relative to ~/.gemini) moves
 * that directory. All are undocumented; `agyKeepsAccountApart` checks them.
 */
export const agyAccountLaunch = (args, env = process.env) => {
  const home = env[AGY_ACCOUNT_HOME_ENV];
  if (!home) return { args, env };
  const launchEnv = { ...env, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1', SSH_CONNECTION: '127.0.0.1 0 127.0.0.1 0' };
  delete launchEnv[AGY_ACCOUNT_HOME_ENV];
  const dataDir = path.relative(path.join(env.HOME || os.homedir(), '.gemini'), home);
  return { args: [`--app_data_dir=${dataDir}`, ...args], env: launchEnv };
};

const lookupOnPath = (platform, env) => {
  try {
    if (platform === 'win32') {
      const where = spawnSync('where.exe', ['agy'], { encoding: 'utf8', timeout: 3000, windowsHide: true });
      return (where.stdout || '').split(/\r?\n/).map((line) => line.trim()).find((line) => line.toLowerCase().endsWith('.exe')) || null;
    }
    // A login shell sees the PATH line the installer adds to the shell profile.
    const shell = env.SHELL || (platform === 'darwin' ? '/bin/zsh' : '/bin/bash');
    const which = spawnSync(shell, ['-lic', 'command -v agy'], { encoding: 'utf8', timeout: 3000, env });
    return (which.stdout || '').trim().split(/\s+/).pop() || null;
  } catch {
    return null;
  }
};

const lookupOnPathAsync = async (platform, env) => {
  if (platform === 'win32') {
    const where = await runCli({ command: 'where.exe', isWindows: true }, ['agy'], { timeoutMs: 3000 });
    return where.stdout.split(/\r?\n/).map((line) => line.trim()).find((line) => line.toLowerCase().endsWith('.exe')) || null;
  }
  const shell = env.SHELL || (platform === 'darwin' ? '/bin/zsh' : '/bin/bash');
  const which = await runCli({ command: shell, isWindows: false }, ['-lic', 'command -v agy'], { timeoutMs: 3000, env });
  return which.stdout.trim().split(/\s+/).pop() || null;
};

const installedAgy = (platform, env, fileExists) => {
  const candidates = platform === 'win32'
    ? [env.LOCALAPPDATA && path.win32.join(env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe')]
    : [env.HOME && path.posix.join(env.HOME, '.local', 'bin', 'agy'), '/usr/local/bin/agy'];
  return candidates.find((candidate) => candidate && fileExists(candidate));
};

/**
 * Returns `{ command }`: an absolute path when agy was found, otherwise the bare
 * name so the spawn fails with ENOENT and the caller reports "not installed".
 */
export const resolveAgyExecutable = ({
  platform = process.platform,
  env = process.env,
  fileExists = fs.existsSync,
  lookup = lookupOnPath,
} = {}) => {
  const installed = installedAgy(platform, env, fileExists);
  if (installed) return { command: installed };

  const found = lookup(platform, env);
  if (found && fileExists(found)) return { command: found };

  return { command: 'agy' };
};

/** `resolveAgyExecutable` with the PATH lookup run as a child process the caller awaits. */
export const resolveAgyExecutableAsync = async ({
  platform = process.platform,
  env = process.env,
  fileExists = fs.existsSync,
  lookup = lookupOnPathAsync,
} = {}) => {
  const installed = installedAgy(platform, env, fileExists);
  if (installed) return { command: installed };

  const found = await lookup(platform, env);
  return { command: found && fileExists(found) ? found : 'agy' };
};

export const spawnAgyProcess = (args, { cwd = process.cwd(), env = process.env } = {}) => {
  const launch = agyAccountLaunch(args, env);
  const [command, scopedArgs] = inAgentScope(resolveAgyExecutable().command, launch.args);
  return spawn(command, scopedArgs, { cwd, env: launch.env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
};

/**
 * Runs a short agy subcommand and collects stdout. Stdin is closed on purpose:
 * agy before 1.1.21 waited on an open stdin pipe for subcommands such as `models`.
 */
export const runAgy = (args, { timeoutMs = 10000, env = process.env } = {}) => new Promise((resolve) => {
  const { command } = resolveAgyExecutable();
  const launch = agyAccountLaunch(args, env);
  let stdout = '';
  let settled = false;
  const finish = (result) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    resolve(result);
  };

  const child = spawn(command, launch.args, { env: launch.env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const timer = setTimeout(() => {
    child.kill('SIGKILL');
    finish({ exitCode: null, stdout, error: new Error(`agy ${args.join(' ')} timed out`) });
  }, timeoutMs);

  child.stdout.on('data', (chunk) => {
    if (stdout.length < OUTPUT_LIMIT) stdout += chunk.toString('utf8');
  });
  child.on('error', (error) => finish({ exitCode: null, stdout, error }));
  child.on('close', (exitCode) => finish({ exitCode, stdout, error: null }));
});

const forceKill = (child, platform) => {
  try {
    if (platform === 'win32' && child.pid) {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 2000 });
    } else {
      child.kill('SIGKILL');
    }
  } catch {
    // The process is already gone.
  }
};

/** Interrupts agy like Ctrl+C, then kills it when it has not exited after `timeoutMs`. */
export const terminateAgyProcess = (child, { timeoutMs = 2500, platform = process.platform } = {}) => {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      forceKill(child, platform);
      resolve();
    }, timeoutMs);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      child.kill('SIGINT');
    } catch {
      // The exit listener or the timer settles the promise.
    }
  });
};
