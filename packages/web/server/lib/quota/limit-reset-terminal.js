import path from 'node:path';
import { resolveClaudeExecutableAsync } from '../engine/claude/platform.js';

// A shell profile may export these although the server itself never saw them.
const PROFILE_CREDENTIALS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_USE_VERTEX',
];

// Typed into the prompt, not sent: without a one-time reset the command may use the weekly 5-hour one at once.
const ARGUMENTS = "--prefill '/limit-reset'";

const quotePosix = (value) => `'${value.replaceAll("'", "'\\''")}'`;
const quotePowerShell = (value) => `'${value.replace(/['\u2018-\u201b]/g, '$&$&')}'`;

const posixCommand = (executable, unset, configDir) => [
  'env',
  ...unset.map((name) => `-u ${name}`),
  ...(configDir ? [`CLAUDE_CONFIG_DIR=${quotePosix(configDir)}`] : []),
  quotePosix(executable),
  ARGUMENTS,
].join(' ');

// Encoded, so it reads the same whether the terminal runs cmd, PowerShell or Git Bash.
const windowsCommand = (executable, unset, configDir) => {
  const script = [
    ...unset.map((name) => `Remove-Item Env:${name} -ErrorAction SilentlyContinue`),
    ...(configDir ? [`$env:CLAUDE_CONFIG_DIR=${quotePowerShell(configDir)}`] : []),
    `& ${quotePowerShell(executable)} ${ARGUMENTS}`,
  ].join('; ');
  return `powershell.exe -NoProfile -EncodedCommand ${Buffer.from(script, 'utf16le').toString('base64')}`;
};

/** The terminal command that opens Claude Code on `/limit-reset` for one account, or null without Claude Code. */
export const limitResetTerminalCommand = async (accounts, accountId, { env = process.env, resolveExecutable = resolveClaudeExecutableAsync } = {}) => {
  const account = accounts.resolve('claude', accountId);
  const { command, isWindows } = await resolveExecutable({ env });
  if (!(isWindows ? path.win32 : path.posix).isAbsolute(command)) return null;

  const build = isWindows ? windowsCommand : posixCommand;
  if (account.id === 'default') return build(command, [], null);

  const accountEnv = accounts.environment('claude', account.id, env);
  const inherited = Object.keys(env).filter((name) => !(name in accountEnv) && /^\w+$/.test(name));
  return build(command, [...new Set([...PROFILE_CREDENTIALS, ...inherited])], accountEnv.CLAUDE_CONFIG_DIR);
};
