import { z } from 'zod';

import { guardRule } from '../engine/guard.js';

const READ_ONLY_TOOLS = new Set(['read', 'grep', 'glob', 'list']);
const SHELL_SYNTAX = /[\n\r|;&<>`]|\$\(|\$\{/;
const SINGLE_COMMANDS = new Set(['ls', 'cat', 'head', 'tail', 'grep', 'wc', 'df', 'du', 'uptime', 'ps', 'journalctl']);
const TWO_WORD_COMMANDS = new Set(['git status', 'git log', 'git diff', 'systemctl status', 'docker ps', 'docker logs']);

// A follow flag never returns, so a voice "yes" would leave the agent stuck on a stream.
const isFollowFlag = (arg) => arg === '--follow' || arg.startsWith('--follow=') || /^-[^-]*[fF]/.test(arg);
const startsWithAny = (prefixes) => (arg) => prefixes.some((prefix) => arg.startsWith(prefix));

const FORBIDDEN_ARGS = {
  tail: isFollowFlag,
  'docker logs': isFollowFlag,
  journalctl: (arg) =>
    isFollowFlag(arg) ||
    startsWithAny(['--vacuum', '--rotate', '--flush', '--sync', '--relinquish-var', '--smart-relinquish-var', '--setup-keys', '--update-catalog'])(arg),
  grep: startsWithAny(['--pre']),
  'git log': (arg) => arg === '-o' || startsWithAny(['--output', '--ext-diff'])(arg),
  'git diff': (arg) => arg === '-o' || startsWithAny(['--output', '--ext-diff'])(arg),
};

const matchCommand = (tokens, extraFirstTokens) => {
  const two = tokens.slice(0, 2).join(' ');
  if (TWO_WORD_COMMANDS.has(two)) return { command: two, args: tokens.slice(2) };
  if (SINGLE_COMMANDS.has(tokens[0])) return { command: tokens[0], args: tokens.slice(1) };
  for (const extra of extraFirstTokens) {
    const extraTokens = extra.trim().split(/\s+/).filter(Boolean);
    if (extraTokens.length > 0 && extraTokens.every((token, index) => tokens[index] === token)) {
      return { command: extraTokens.join(' '), args: tokens.slice(extraTokens.length) };
    }
  }
  return null;
};

/**
 * Whether a permission request may be approved by voice. Allow-list only: read-only tools, and a single
 * shell command from a short list with no shell syntax. Everything else is critical and needs the screen.
 */
export function isVoiceApprovable({ tool, input }, extraFirstTokens = []) {
  const toolName = String(tool ?? '').toLowerCase();
  if (READ_ONLY_TOOLS.has(toolName)) return true;
  if (toolName !== 'bash') return false;

  const command = String(input?.command ?? '');
  if (SHELL_SYNTAX.test(command)) return false;
  const tokens = command.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return false;

  const match = matchCommand(tokens, extraFirstTokens);
  if (!match) return false;
  const forbidden = FORBIDDEN_ARGS[match.command];
  return !forbidden || !match.args.some(forbidden);
}


// The irreversible classes: deleting, pushing to master/main, deploying to production
// and paying. Everything else is approved for the conversation. A block list can be dodged by a hidden delete;
// That risk is accepted, so the checks below narrow it where cheap: wrappers are peeled off, quotes dropped,
// nested, inline-code and remote commands scanned, and a command name it cannot read counts as irreversible.

// Deleting written inside inline code, SQL or a quoted argument list, wherever it appears in the command.
const DELETE_IN_TEXT = [
  /shutil\s*\.\s*rmtree/i,
  /\bos\s*\.\s*(remove|unlink|rmdir|removedirs)\b/i,
  /\.\s*unlink\s*\(/i,
  /\bfs(\s*\.\s*promises)?\s*\.\s*(rm|rmdir|unlink)(sync)?\b/i,
  /\b(rimraf|rmsync|unlinksync|rmdirsync)\b/i,
  /\b(file|files|dir|fileutils)\s*\.\s*(delete\w*|unlink|rm\w*|remove\w*|rmdir)/i,
  /\bos\s*\.\s*removeall\b/i,
  /\bremove-item\b/i,
  /\b(dropdatabase|flushall|flushdb)\b/i,
  /["'](rm|rmdir|unlink|shred)["']/,
  /\bdrop\s+(table|database|schema)\b/i,
  /\btruncate\s+table\b/i,
  /\bdb\s*\.\s*(\w+\s*\.\s*)?(drop|dropdatabase|deletemany|remove)\s*\(/i,
  /\bdelete\s+from\b(?![^;]*\bwhere\b)/i,
];
const PAYMENT_WORD = /(^|[^a-z])(pay|payments?|charges?|checkout|purchases?|stripe|iyzico|paypal|orders?)([^a-z]|$)/;
const DELETE_WORD = /(^|[^a-z])(delete|remove|trash|destroy|drop|purge|erase|wipe)([^a-z]|$)/;
const DEPLOY_WORD = /(^|[^a-z])(deploy|deployment|publish|release)([^a-z]|$)/;
const DEPLOY_SCRIPT = /deploy|^release|^install-.*\.sh$|-install.*\.sh$/;
const DEPLOY_TARGET = /deploy|release|publish/;
// Splitting ignores quotes on purpose: `bash -c 'rm x; ls'` yields `rm x` as a command of its own. `\;` is a
// literal semicolon (find's -exec terminator), not a separator.
const SEGMENT_SPLIT = /\r?\n|&&|\|\||\$\(|<\(|>\(|(?<!\\);|[&|(){}`]/;
// find's quoted terminator and `{}` placeholder, rewritten so splitting keeps all of find's actions together.
const FIND_TERMINATOR = /(^|\s)(['"]);\2(?=\s|$)/g;
const FIND_EXEC = /^-(exec|execdir|ok|okdir)$/;
const FIND_PLACEHOLDER = /\{\}/g;
// `&>` and `2>&1` would be split at `&`; neither empties a file without a command in front of it.
const FD_REDIRECT = /\d*>&(\d+|-)(?=[\s;&|)'"]|$)|&(?=>)/g;
// `>& file` writes the file, like `> file`.
const FILE_REDIRECT = />&/g;
// `A="x y" cmd`: words are split at spaces, so the value would be read as the command.
const QUOTED_ASSIGNMENT = /(^|[\s;&|("'`])([A-Za-z_]\w*=)("(\\.|[^"\\`$]|\$(?!\())*"|'[^']*')/g;
const DEV_NULL_REDIRECT = /\d?>>?\s*\/dev\/null/g;
// `> f`, `: > f`, `cat /dev/null > f`, `echo -n "" > f`: the file is left empty (or holds one newline).
const EMPTY_OUTPUT = String.raw`(:|true|cat\s+\/dev\/null|echo(\s+-[neE]+)*(\s+(''|""))?|printf(\s+(''|""))?)`;
const EMPTYING_REDIRECT = new RegExp(String.raw`^\s*${EMPTY_OUTPUT}?\s*>\s*[^\s>]`);
const EMPTYING_TEE = new RegExp(String.raw`(^|[;&|]\s*)${EMPTY_OUTPUT}\s*\|\s*(sudo\s+)?tee(?![^|;&]*\s(-a|--append)\b)\s+\S`);

// `source x.sh` and `. x.sh` run the script like `bash x.sh` does.
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'source', '.']);
const POWERSHELL_OPTIONS_WITH_VALUE = ['-executionpolicy', '-ep', '-windowstyle', '-outputformat', '-inputformat', '-configurationname', '-workingdirectory', '-file', '-f'];
const ANSIBLE_DRY_RUN = new Set(['--check', '-C', '--syntax-check', '--list-hosts', '--list-tasks']);
const ARTISAN_WIPE = /^(migrate:(fresh|reset|refresh|rollback)|db:wipe)$/;
const RAILS_WIPE = new Set(['db:drop', 'db:reset', 'db:schema:load', 'db:rollback', 'db:migrate:reset']);
const SQL_CLIENTS = new Set(['psql', 'mysql', 'mariadb', 'sqlite3', 'sqlcmd', 'duckdb', 'clickhouse-client']);
const SQL_WIPE = /\b(drop\s+[a-z]+|drop|truncate)\b/gi;
// Ansible modules that only read; any other module changes the target hosts.
const ANSIBLE_READ_MODULES = new Set(['ping', 'setup', 'gather_facts', 'stat', 'debug', 'slurp', 'find', 'service_facts', 'package_facts', 'assert', 'wait_for', 'uri', 'fetch']);
const ANSIBLE_COMMAND_MODULES = new Set(['shell', 'command', 'raw']);
const INTERPRETERS = new Set(['python', 'python3', 'node', 'perl', 'ruby', 'php', 'osascript', 'deno', 'lua']);
const INLINE_CODE_FLAGS = new Set(['-c', '-e', '-E', '-r', '--eval', 'eval']);
const DELETE_PROGRAMS = new Set(['rm', 'rmdir', 'unlink', 'shred', 'srm']);
const NETWORK_TOOLS = new Set(['curl', 'wget', 'http', 'https', 'xh']);
const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun', 'cargo', 'dart', 'flutter', 'gem', 'twine', 'poetry', 'pod']);
const TASK_RUNNERS = new Set(['make', 'just', 'task', 'rake', 'gradle', 'gradlew', 'mage']);
const REMOTE_WRITERS = new Set(['tee', 'cp', 'mv', 'install', 'ln', 'scp', 'rsync', 'dd']);
const PROTECTED_BRANCHES = new Set(['master', 'main']);
// `do rm x` and `then rm x` are what splitting a loop or a condition at `;` leaves.
const PASS_THROUGH = new Set(['do', 'then', 'else', 'elif', 'if', 'while', 'until', '!', 'sudo', 'doas', 'env', 'nohup', 'time', 'command', 'builtin', 'exec', 'eval', 'nice', 'ionice', 'stdbuf', 'caffeinate', 'xargs', 'timeout', 'gtimeout', 'watch', 'npx', 'bunx', 'pnpx', 'systemd-run']);
// The command these wrappers run starts after one positional argument: the duration.
const WRAPPER_FIRST_ARG = new Set(['timeout', 'gtimeout']);
const OPTIONS_WITH_VALUE = {
  sudo: ['-u', '-g', '-C', '-p', '-h', '-U', '-r', '-t', '-D', '-R'],
  doas: ['-u', '-C'],
  env: ['-u', '-C', '--unset', '--chdir'],
  nice: ['-n', '--adjustment'],
  ionice: ['-c', '-n', '-p'],
  xargs: ['-I', '-n', '-P', '-L', '-d', '-E', '-s', '-a', '--arg-file', '--delimiter', '--max-args', '--max-procs'],
  timeout: ['-s', '-k', '--signal', '--kill-after'],
  gtimeout: ['-s', '-k', '--signal', '--kill-after'],
  watch: ['-n', '-d', '--interval'],
  npx: ['-p', '--package'],
  'systemd-run': ['-u', '--unit', '-p', '--property', '-M', '--machine', '-H', '--host', '-E', '--setenv', '--description', '--slice', '--uid', '--gid', '--nice', '--working-directory', '--on-active', '--on-calendar'],
  shell: ['-o', '-O', '--rcfile', '--init-file'],
  ssh: ['-p', '-i', '-l', '-o', '-F', '-J', '-L', '-R', '-D', '-E', '-b', '-c', '-m', '-O', '-Q', '-S', '-W', '-w', '-B', '-e', '-I'],
  docker: ['-e', '-u', '-w', '--env', '--user', '--workdir', '--env-file', '--name', '-v', '--volume', '-p', '--publish'],
  dockerGlobal: ['-H', '--host', '-c', '--context', '--config', '-l', '--log-level', '--tlscacert', '--tlscert', '--tlskey'],
  kubectl: ['-n', '--namespace', '--context', '--cluster', '--user', '--kubeconfig', '-s', '--server', '--token', '--as', '--as-group', '-v', '--request-timeout', '-l', '--selector', '-o', '--output', '-f', '--filename', '-k', '--kustomize', '--grace-period', '--timeout', '-c', '--container'],
  helm: ['-n', '--namespace', '--kube-context', '--kubeconfig', '--kube-apiserver', '--kube-token', '--registry-config', '--repository-config', '--repository-cache'],
  rsync: ['-e', '--rsh', '--rsync-path', '--exclude', '--include', '--exclude-from', '--include-from', '--files-from', '-f', '--filter', '--chmod', '--chown', '--log-file', '--partial-dir', '-T', '--temp-dir', '--port', '--password-file', '--bwlimit', '-B', '--block-size', '--compare-dest', '--copy-dest', '--link-dest', '--backup-dir', '--suffix'],
  scp: ['-P', '-i', '-o', '-F', '-l', '-c', '-J', '-S', '-D', '-X'],
  ansible: ['-m', '--module-name', '-a', '--args', '-i', '--inventory', '-u', '--user', '-e', '--extra-vars', '-f', '--forks', '-l', '--limit', '-b', '--become-user', '-T', '--timeout', '-M', '--module-path', '-P', '--poll', '-B', '--background'],
  compose: ['-f', '--file', '-p', '--project-name', '--profile', '--env-file'],
  git: ['-C', '--git-dir', '--work-tree', '--namespace', '--exec-path'],
  gitPush: ['-o', '--push-option', '--repo', '--receive-pack', '--exec'],
};

const irreversible = (rule) => ({ tier: 'irreversible', rule });
/** Every rule that caught a part of the command, as one rule (`delete-rm+git-push-force`); null when none did. */
const combine = (results) => {
  const rules = new Set(results.flatMap((result) => result?.rule.split('+') ?? []));
  return rules.size > 0 ? irreversible([...rules].join('+')) : null;
};

// A Windows path keeps its backslashes; elsewhere a backslash only escapes the next character.
const cleanToken = (token) => {
  const unquoted = token.replace(/['"]/g, '');
  return /^([A-Za-z]:|\.{1,2})\\/.test(unquoted) ? unquoted : unquoted.replace(/\\/g, '');
};
const baseName = (token) => token.split(/[\\/]/).pop().toLowerCase().replace(/\.exe$/, '');
const isAssignment = (token) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(token);
const isRemotePath = (token) => /^[^/\s-][^/\s]*:/.test(token) && !/^[a-z]+:\/\//i.test(token);
/** Positional arguments, with the values of the options in `withValue` left out. */
const positionals = (args, withValue = []) => {
  const found = [];
  for (let index = 0; index < args.length; index += 1) {
    if (withValue.includes(args[index])) index += 1;
    else if (!args[index].startsWith('-')) found.push(args[index]);
  }
  return found;
};
const lastPositional = (args, withValue) => positionals(args, withValue).at(-1) ?? '';

/** The index of the first positional token at or after `start`, skipping options and the values of `withValue`. */
const skipOptions = (tokens, start, withValue = []) => {
  let index = start;
  while (index < tokens.length && tokens[index].startsWith('-') && tokens[index] !== '--') {
    index += withValue.includes(tokens[index]) ? 2 : 1;
  }
  return tokens[index] === '--' ? index + 1 : index;
};

/** Peels wrappers and prefixes (`sudo`, `env`, `VAR=1`, `timeout 5`, `bash -c`, `xargs`) off a command. */
const unwrap = (tokens) => {
  let index = 0;
  while (index < tokens.length) {
    const name = baseName(tokens[index]);
    if (isAssignment(tokens[index])) {
      index += 1;
    } else if (PASS_THROUGH.has(name)) {
      index = skipOptions(tokens, index + 1, OPTIONS_WITH_VALUE[name]);
      while (index < tokens.length && isAssignment(tokens[index])) index += 1;
      if (WRAPPER_FIRST_ARG.has(name)) index += 1;
    } else if (SHELLS.has(name)) {
      // `bash -c 'cmd'` runs cmd and `bash script.sh` the script: either way the next word is what runs.
      index = skipOptions(tokens, index + 1, OPTIONS_WITH_VALUE.shell);
      if (index >= tokens.length) return { tokens: [], readsStdin: true };
    } else {
      break;
    }
  }
  return { tokens: tokens.slice(index), readsStdin: false };
};

const pushTarget = (refspec) => refspec.split(':').pop().replace(/^\+/, '').replace(/^(refs\/)?heads\//, '');
// HEAD, a wildcard or a variable may turn out to be main.
const mayBeProtected = (target) => PROTECTED_BRANCHES.has(target) || target === 'HEAD' || target === '@' || /[*$]/.test(target);

const classifyGitPush = (args) => {
  const has = (long, short) => args.some((arg) => long.test(arg) || short?.test(arg));
  const refspecs = positionals(args, OPTIONS_WITH_VALUE.gitPush).slice(1);
  const mirrors = has(/^--(mirror|prune)$/);
  const forces = mirrors || has(/^--force/, /^-[a-zA-Z]*f/) || refspecs.some((refspec) => refspec.startsWith('+'));
  const deletes = mirrors || has(/^--delete$/, /^-[a-zA-Z]*d/) || refspecs.some((refspec) => refspec.startsWith(':'));
  // No refspec pushes whatever the current branch tracks, which may be main.
  const reachesMain = mirrors || args.includes('--all') || refspecs.length === 0 || refspecs.map(pushTarget).some(mayBeProtected);
  return combine([
    forces ? irreversible('git-push-force') : null,
    deletes ? irreversible('git-push-delete') : null,
    reachesMain ? irreversible('git-push-main') : null,
  ]);
};

const classifyGit = (args) => {
  const index = skipOptions(args, 0, OPTIONS_WITH_VALUE.git);
  const globals = args.slice(0, index);
  const subArgs = args.slice(index + 1);
  // `-c alias.x=!cmd` or `-c core.sshCommand=…` runs a command that is not on the line.
  if (globals.some((arg) => arg.startsWith('-c') || arg.startsWith('--config-env'))) return irreversible('git-config-override');
  const has = (...flags) => subArgs.some((arg) => flags.includes(arg));
  switch (args[index]) {
    case 'push':
      return classifyGitPush(subArgs);
    case 'clean':
      return irreversible(subArgs.some((arg) => /^(--dry-run|-[dfiqxX]*n[dfiqxX]*)$/.test(arg)) ? 'git-clean-dry-run' : 'git-clean');
    case 'reset':
      return has('--hard', '--merge', '--keep') ? irreversible('git-reset-hard') : null;
    case 'branch':
      if (!subArgs.some((arg) => /^(-[a-zA-Z]*[dD][a-zA-Z]*|--delete)$/.test(arg))) return null;
      return irreversible(subArgs.some((arg) => /^(-[a-zA-Z]*[Df][a-zA-Z]*|--force)$/.test(arg)) ? 'git-branch-delete-force' : 'git-branch-delete');
    case 'stash':
      return has('drop', 'clear') ? irreversible(`git-stash-${has('clear') ? 'clear' : 'drop'}`) : null;
    case 'checkout':
      // A tree-ish followed by paths (`git checkout HEAD file`) overwrites them; `-B` resets an existing branch.
      return has('--', '.', '-f', '--force', '-B') || positionals(subArgs, ['-b', '--orphan']).length > 1 ? irreversible('git-discard') : null;
    case 'switch':
      return has('-f', '--force', '--discard-changes', '-C', '--force-create') ? irreversible('git-discard') : null;
    case 'restore':
      return has('--staged', '-S') && !has('--worktree', '-W') ? null : irreversible('git-discard');
    case 'rm':
      return has('--cached') ? null : irreversible('git-rm');
    case 'worktree':
      return ['remove', 'prune'].includes(subArgs[0]) ? irreversible(`git-worktree-${subArgs[0]}`) : null;
    case 'update-ref':
      return has('-d', '--delete') ? irreversible('git-update-ref-delete') : null;
    case 'reflog':
      return ['expire', 'delete'].includes(subArgs[0]) ? irreversible(`git-reflog-${subArgs[0]}`) : null;
    case 'gc':
      return has('--prune=now', '--prune=all') ? irreversible('git-gc-prune') : null;
    default:
      return null;
  }
};

const classifyCompose = (args) => {
  const action = args[skipOptions(args, 0, OPTIONS_WITH_VALUE.compose)];
  if (action === 'down') {
    const deleted = combine([
      args.some((arg) => arg === '-v' || arg === '--volumes') ? irreversible('delete-docker-volume') : null,
      args.some((arg) => arg.startsWith('--rmi')) ? irreversible('delete-docker-image') : null,
    ]);
    if (deleted) return deleted;
  }
  return ['up', 'restart', 'start', 'stop', 'down'].includes(action) ? irreversible(`deploy-docker-compose-${action}`) : null;
};

const classifyDocker = (globalArgs) => {
  const [sub, ...rest] = globalArgs.slice(skipOptions(globalArgs, 0, OPTIONS_WITH_VALUE.dockerGlobal));
  if (sub === 'compose') return classifyCompose(rest);
  if (sub === 'rm') return irreversible('delete-docker-container');
  if (sub === 'rmi') return irreversible('delete-docker-image');
  if (['volume', 'image', 'container', 'network', 'system', 'builder'].includes(sub) && ['rm', 'prune'].includes(rest[0])) {
    return irreversible(`delete-docker-${sub}-${rest[0]}${sub === 'system' && rest.some((arg) => arg.startsWith('--volumes')) ? '-volumes' : ''}`);
  }
  if (sub !== 'exec' && sub !== 'run') return null;
  const index = skipOptions(rest, 0, OPTIONS_WITH_VALUE.docker);
  return classifyTokens(rest.slice(index + 1), true);
};

const classifyInlineCode = (args) => {
  const flag = args.findIndex((arg) => INLINE_CODE_FLAGS.has(arg));
  if (flag < 0) {
    const script = args.find((arg) => arg !== '-' && !arg.startsWith('-'));
    // An interpreter with no script reads its program from stdin, e.g. `curl … | python3`.
    if (!script) return irreversible('opaque-stdin');
    if (DEPLOY_SCRIPT.test(baseName(script))) return irreversible('deploy-script');
    return PAYMENT_WORD.test(baseName(script)) ? irreversible('payment-script') : null;
  }
  const code = args.slice(flag + 1);
  if (code.some((token) => DELETE_PROGRAMS.has(baseName(token)))) return irreversible('delete-in-code');
  return classifyTokens(code);
};

// `powershell -Command "Remove-Item x"` and `cmd /c del x` run their arguments as a command.
const classifyPowerShell = (args) => {
  const lower = args.map((arg) => arg.toLowerCase());
  if (lower.some((arg) => ['-encodedcommand', '-enc', '-e', '-ec'].includes(arg))) return irreversible('opaque-command');
  const file = lower.findIndex((arg) => arg === '-file' || arg === '-f');
  if (file >= 0) return DEPLOY_SCRIPT.test(baseName(args[file + 1] ?? '')) ? irreversible('deploy-script') : null;
  const command = lower.findIndex((arg) => arg === '-command' || arg === '-c');
  const start = command >= 0 ? command + 1 : skipOptions(lower, 0, POWERSHELL_OPTIONS_WITH_VALUE);
  return classifyTokens(args.slice(start));
};

const classifyCmd = (args) => {
  const run = args.findIndex((arg) => /^\/[ck]$/i.test(arg));
  return run >= 0 ? classifyTokens(args.slice(run + 1)) : null;
};

const httpMethod = (args) => {
  const flag = args.findIndex((arg) => /^(-[a-zA-Z]*X|--method|--request)$/.test(arg));
  if (flag >= 0) return args[flag + 1];
  return args.find((arg) => /^(-[a-zA-Z]*X[a-zA-Z]+$|--method=|--request=)/.test(arg))?.replace(/^(-[a-zA-Z]*?X|--method=|--request=)/, '');
};
// HTTPie and xh take the method as the first positional argument: `http DELETE url`.
const METHOD_FIRST_TOOLS = new Set(['http', 'https', 'xh']);
const isHttpDelete = (name, args) => {
  const method = httpMethod(args) ?? (METHOD_FIRST_TOOLS.has(name) ? args.find((arg) => !arg.startsWith('-')) : undefined);
  return method?.toUpperCase() === 'DELETE';
};

const STRIPE_READS = new Set(['list', 'retrieve', 'get']);
// An allow-list: an option that may send data (`-sd`, `--json`, `-K file`) or a variable must not pass for a read.
const FETCH_OPTION = /^(-[sSfLkiIvgoOqHuAmb46]+-?|--(silent|show-error|fail|location|header|include|head|compressed|max-time|user|output|quiet))$/;
const readsPayments = (name, args) => {
  if (name === 'stripe') return STRIPE_READS.has(args[0]) || STRIPE_READS.has(args[1]);
  return ['curl', 'wget'].includes(name) && args.every((arg) => !arg.startsWith('$') && (!arg.startsWith('-') || FETCH_OPTION.test(arg)));
};

// REST endpoints that merge into, or move, a branch: a pull request merge, the merges API, a ref update on main.
const GH_API_MERGE = /\/pulls\/\d+\/merge\b|\/merges\b|\/git\/refs\/heads\/(main|master)\b/;

const classifyGh = (args) => {
  const [group, action] = args;
  if (group === 'pr' && action === 'merge') return irreversible('git-push-main');
  if (action?.startsWith('delete')) return irreversible(`delete-gh-${group}${action.slice('delete'.length)}`);
  if (group === 'release' && (action === 'create' || action === 'upload')) return irreversible('deploy-publish-gh');
  if (group === 'workflow' && action === 'run' && DEPLOY_TARGET.test(args[2] ?? '')) return irreversible('deploy-workflow');
  if (group !== 'api') return null;
  const method = httpMethod(args)?.toUpperCase();
  if (method === 'DELETE') return irreversible('delete-gh-api');
  if (!['PUT', 'POST', 'PATCH'].includes(method) || !args.some((arg) => GH_API_MERGE.test(arg))) return null;
  // A ref update can move the branch back as well as forward.
  return irreversible(args.some((arg) => arg.includes('/git/refs/')) ? 'git-push-force+git-push-main' : 'git-push-main');
};

const classifyAnsible = (rawArgs) => {
  // --module-name=reboot and --args=... are the same options as their spaced forms.
  const args = rawArgs.flatMap((arg) => (/^--(module-name|args)=/.test(arg) ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg]));
  const option = (...flags) => args[args.findIndex((arg) => flags.includes(arg)) + 1];
  const module = (args.includes('-m') || args.includes('--module-name') ? option('-m', '--module-name') : 'command').split('.').pop();
  if (ANSIBLE_COMMAND_MODULES.has(module)) {
    const argsFlag = args.findIndex((arg) => arg === '-a' || arg === '--args');
    return argsFlag < 0 ? null : classifyTokens(args.slice(argsFlag + 1), true);
  }
  if (module === 'uri' && /\bmethod=["']?delete\b/i.test(args.join(' '))) return irreversible('delete-http');
  if (ANSIBLE_READ_MODULES.has(module) || args.some((arg) => ANSIBLE_DRY_RUN.has(arg))) return null;
  return args.includes('state=absent') ? irreversible(`delete-ansible-${module}`) : irreversible('deploy-ansible');
};

const classifyArtisan = (args) => {
  const artisan = args.findIndex((arg) => baseName(arg) === 'artisan');
  const command = args.slice(artisan + 1).find((arg) => !arg.startsWith('-'));
  return artisan >= 0 && ARTISAN_WIPE.test(command ?? '') ? irreversible(`delete-database-${command}`) : null;
};
const classifyRails = (args) => combine(args.filter((arg) => RAILS_WIPE.has(arg)).map((arg) => irreversible(`delete-database-${arg}`)));
const deleteCommand = () => irreversible('delete-rm');
const serviceCommand = (action) => () => irreversible(`deploy-service-${action}`);
const subcommand = (args, name) => args[skipOptions(args, 0, OPTIONS_WITH_VALUE[name])];
const CLOUD_DELETE = /^(rm|rb|(delete|terminate|purge|remove|deregister|destroy)(-[a-z-]+)?)$/;
/** `aws s3 rm`, `gcloud compute instances delete`: named by every word up to the deleting one. */
const cloudCommand = (name) => (args) => {
  const words = positionals(args);
  const action = words.findIndex((word) => CLOUD_DELETE.test(word));
  if (action >= 0) return irreversible(`delete-${[name, ...words.slice(0, action + 1)].join('-')}`);
  return args.includes('--delete') ? irreversible(`delete-${[name, ...words.slice(0, 2)].join('-')}`) : null;
};
const destroyCommand = (name) => (args) => (subcommand(args) === 'destroy' ? irreversible(`delete-${name}-destroy`) : null);
const terraformCommand = (name) => (args) => {
  if (subcommand(args) !== 'apply') return destroyCommand(name)(args);
  return irreversible(args.some((arg) => /^--?destroy$/.test(arg)) ? `delete-${name}-destroy` : `deploy-${name}-apply`);
};
const remoteCopy = (name) => (args) => (isRemotePath(lastPositional(args, OPTIONS_WITH_VALUE[name])) ? irreversible('deploy-copy-remote') : null);

const RULES = {
  rm: () => irreversible('delete-rm'),
  rmdir: () => irreversible('delete-rm'),
  unlink: () => irreversible('delete-rm'),
  shred: () => irreversible('delete-rm'),
  srm: () => irreversible('delete-rm'),
  truncate: () => irreversible('delete-truncate'),
  cp: (args) => (args.filter((arg) => !arg.startsWith('-'))[0] === '/dev/null' ? irreversible('delete-empty-file') : null),
  dd: (args) => (args.some((arg) => arg.startsWith('of=')) ? irreversible('delete-dd') : null),
  diskutil: (args) => (/^(erase|zerodisk|secureerase|reformat|partitiondisk)/i.test(args[0] ?? '') ? irreversible(`delete-disk-${args[0].toLowerCase()}`) : null),
  crontab: (args) => (args.includes('-r') ? irreversible('delete-crontab') : null),
  security: (args) => (/^delete/.test(args[0] ?? '') ? irreversible(`delete-keychain-${args[0]}`) : null),
  find: (args) => {
    const found = args.includes('-delete') ? [irreversible('delete-find')] : [];
    for (const [index, arg] of args.entries()) {
      if (!FIND_EXEC.test(arg)) continue;
      const end = args.findIndex((token, at) => at > index && (token === ';' || token === '+'));
      found.push(classifyTokens(args.slice(index + 1, end < 0 ? undefined : end)));
    }
    return combine(found);
  },
  git: classifyGit,
  docker: classifyDocker,
  'docker-compose': classifyCompose,
  launchctl: (args) => {
    if (['remove', 'bootout'].includes(args[0])) return irreversible('delete-launchd');
    return ['kickstart', 'load', 'unload', 'bootstrap', 'start', 'stop', 'restart', 'enable', 'disable'].includes(args[0]) ? irreversible(`deploy-launchd-${args[0]}`) : null;
  },
  systemctl: (args) => {
    const action = args[skipOptions(args, 0, ['-H', '--host', '-M', '--machine'])];
    return ['restart', 'start', 'stop', 'reload', 'enable', 'disable', 'try-restart', 'reload-or-restart', 'mask', 'kill'].includes(action)
      ? irreversible(`deploy-systemctl-${action}`)
      : null;
  },
  service: (args) => (['restart', 'start', 'stop', 'reload'].includes(args[1]) ? irreversible(`deploy-service-${args[1]}`) : null),
  pm2: (args) => (['restart', 'reload', 'delete', 'start', 'stop', 'deploy'].includes(args[0]) ? irreversible(`deploy-pm2-${args[0]}`) : null),
  kubectl: (args) => {
    const action = subcommand(args, 'kubectl');
    if (action === 'exec' && args.includes('--')) return classifyTokens(args.slice(args.indexOf('--') + 1), true);
    if (!['apply', 'delete', 'rollout', 'scale', 'create', 'replace', 'patch', 'set', 'drain', 'cordon'].includes(action)) return null;
    if (action === 'apply') return irreversible(args.some((arg) => arg.startsWith('--prune')) ? 'deploy-kubectl-apply-prune' : 'deploy-kubectl-apply');
    // `rollout status` only reads and `delete pod` is not `delete namespace`: the next word belongs to the action.
    const next = ['delete', 'rollout', 'create', 'set'].includes(action) ? subcommand(args.slice(args.indexOf(action) + 1), 'kubectl')?.split('/')[0] : undefined;
    return irreversible(['deploy-kubectl', action, next].filter(Boolean).join('-'));
  },
  helm: (args) => {
    const action = subcommand(args, 'helm');
    return ['install', 'upgrade', 'uninstall', 'rollback', 'delete'].includes(action) ? irreversible(`deploy-helm-${action}`) : null;
  },
  terraform: terraformCommand('terraform'),
  tofu: terraformCommand('tofu'),
  terragrunt: terraformCommand('terragrunt'),
  pulumi: destroyCommand('pulumi'),
  cdk: destroyCommand('cdk'),
  vagrant: destroyCommand('vagrant'),
  cdktf: destroyCommand('cdktf'),
  sst: destroyCommand('sst'),
  zfs: destroyCommand('zfs'),
  zpool: destroyCommand('zpool'),
  virsh: destroyCommand('virsh'),
  aws: cloudCommand('aws'),
  gcloud: cloudCommand('gcloud'),
  gsutil: cloudCommand('gsutil'),
  az: cloudCommand('az'),
  fly: cloudCommand('fly'),
  flyctl: cloudCommand('flyctl'),
  sls: cloudCommand('sls'),
  serverless: cloudCommand('serverless'),
  eas: (args) => (['submit', 'update'].includes(args[0]) ? irreversible('deploy-store') : null),
  fastlane: () => irreversible('deploy-store'),
  xcrun: (args) => (['altool', 'notarytool'].includes(args[0]) ? irreversible('deploy-store') : null),
  vercel: (args) => (args.includes('--prod') ? irreversible('deploy-command') : null),
  reboot: () => irreversible('deploy-reboot'),
  shutdown: (args) => irreversible(args[0] === '-c' ? 'deploy-shutdown-cancel' : 'deploy-shutdown'),
  halt: () => irreversible('deploy-shutdown'),
  poweroff: () => irreversible('deploy-shutdown'),
  scp: remoteCopy('scp'),
  rsync: (args) => {
    const deletes = args.some((arg) => arg.startsWith('--delete') || arg === '--remove-source-files');
    return combine([deletes ? irreversible('delete-rsync') : null, remoteCopy('rsync')(args)]);
  },
  ssh: (args) => classifyTokens(args.slice(skipOptions(args, 0, OPTIONS_WITH_VALUE.ssh) + 1), true),
  powershell: classifyPowerShell,
  pwsh: classifyPowerShell,
  cmd: classifyCmd,
  'remove-item': deleteCommand,
  ri: deleteCommand,
  del: deleteCommand,
  erase: deleteCommand,
  rd: deleteCommand,
  'clear-content': deleteCommand,
  'stop-service': serviceCommand('stop'),
  'start-service': serviceCommand('start'),
  'restart-service': serviceCommand('restart'),
  net: (args) => {
    const action = args[0]?.toLowerCase();
    return ['stop', 'start', 'pause', 'continue'].includes(action) ? irreversible(`deploy-service-${action}`) : null;
  },
  // `sc delete` removes the service's registration, not just its state.
  sc: (args) => {
    const lower = args.map((arg) => arg.toLowerCase());
    if (lower.includes('delete')) return irreversible('delete-service');
    const action = lower.find((arg) => ['stop', 'start', 'config', 'pause', 'continue', 'failure'].includes(arg));
    return action ? irreversible(`deploy-service-${action}`) : null;
  },
  gh: classifyGh,
  'ansible-playbook': (args) => (args.some((arg) => ANSIBLE_DRY_RUN.has(arg)) ? null : irreversible('deploy-ansible')),
  ansible: classifyAnsible,
  php: classifyArtisan,
  artisan: (args) => classifyArtisan(['artisan', ...args]),
  rails: classifyRails,
  rake: classifyRails,
  prisma: (args) => {
    if (args[0] === 'migrate' && args[1] === 'reset') return irreversible('delete-database-prisma');
    return args[0] === 'db' && args[1] === 'push' && args.includes('--force-reset') ? irreversible('delete-database-prisma') : null;
  },
  dropdb: () => irreversible('delete-database-drop-database'),
};

const classifyPackageScript = (name, args) => {
  if (args.includes('publish') || (name === 'twine' && args[0] === 'upload') || (name === 'gem' && args[0] === 'push')) return irreversible(`deploy-publish-${name}`);
  const script = args[args[0] === 'run' || args[0] === 'run-script' ? 1 : 0] ?? '';
  if (DEPLOY_TARGET.test(script)) return irreversible('deploy-script');
  return PAYMENT_WORD.test(script.toLowerCase()) ? irreversible('payment-script') : null;
};

/** One simple command. `remote` marks a command that runs on another machine (ssh, docker exec), which its rule names. */
function classifyTokens(rawTokens, remote = false) {
  const result = classifySimple(rawTokens, remote);
  return result && remote ? combine([result, irreversible('remote')]) : result;
}

function classifySimple(rawTokens, remote) {
  const { tokens, readsStdin } = unwrap(rawTokens);
  if (readsStdin) return irreversible('opaque-stdin');
  if (tokens.length === 0) return null;
  // A command name it cannot read (`$RM`, `${X}`) may be anything.
  if (tokens[0].includes('$')) return irreversible('opaque-command');
  const name = baseName(tokens[0]);
  const args = tokens.slice(1);
  if (remote && (REMOTE_WRITERS.has(name) || args.some((arg) => /^>(?!&)/.test(arg)))) return irreversible(`deploy-remote-write-${REMOTE_WRITERS.has(name) ? name : 'redirect'}`);
  if (/^mkfs/.test(name)) return irreversible('delete-disk');
  const sqlWipes = SQL_CLIENTS.has(name) ? (args.join(' ').match(SQL_WIPE) ?? []) : [];
  if (sqlWipes.length > 0) return combine(sqlWipes.map((wipe) => irreversible(`delete-database-${wipe.toLowerCase().replace(/\s+/, '-')}`)));
  const rule = RULES[name]?.(args);
  if (rule) return rule;
  if (INTERPRETERS.has(name) || (name === 'bun' && args[0] === '-e')) return classifyInlineCode(args);
  if (PACKAGE_MANAGERS.has(name)) return classifyPackageScript(name, args);
  if (TASK_RUNNERS.has(name) && DEPLOY_TARGET.test(args.find((arg) => !arg.startsWith('-')) ?? '')) return irreversible('deploy-script');
  if (DEPLOY_SCRIPT.test(name) || args.some((arg) => arg === 'deploy' || /^deploy[:-]/.test(arg))) return irreversible('deploy-script');
  const pays = PAYMENT_WORD.test(name) || (NETWORK_TOOLS.has(name) && PAYMENT_WORD.test(args.join(' ').toLowerCase()));
  const paymentRule = readsPayments(name, args) ? 'payment-read' : 'payment-command';
  return combine([
    NETWORK_TOOLS.has(name) && isHttpDelete(name, args) ? irreversible('delete-http') : null,
    pays ? irreversible(paymentRule) : null,
  ]);
}

const segmentTokens = (segment) => segment.trim().split(/\s+/).map(cleanToken).filter(Boolean);
const splittable = (command) => command.replace(FD_REDIRECT, '').replace(FILE_REDIRECT, '>').replace(FIND_TERMINATOR, '$1\\;').replace(FIND_PLACEHOLDER, '_');
/**
 * The command as written, and with quoted assignment values left out. Both are checked: only the second sees past
 * `A="x y"`, and it can swallow a command between two unrelated quotes (`echo "x='"; rm y; echo "'"`).
 */
const readings = (command) => [...new Set([command, command.replace(QUOTED_ASSIGNMENT, '$1$2_')])].map(splittable);

const PROGRAM_NAME = /^[\w./~[-]+=?$/;
const MAX_NAMED_PROGRAMS = 8;
const LOOP_WORDS = new Set(['for', 'done', 'fi']);
/** The program of one simple command, the ones it starts (ssh, `find -exec`), and what changes how it runs: sudo, `PATH=`. */
const simplePrograms = (words) => {
  const { tokens } = unwrap(words);
  const prefix = words.slice(0, words.length - tokens.length);
  const names = prefix.flatMap((word) => {
    if (isAssignment(word)) return word.slice(0, word.indexOf('=') + 1);
    return ['sudo', 'doas'].includes(baseName(word)) ? baseName(word) : [];
  });
  if (tokens.length === 0 || LOOP_WORDS.has(tokens[0])) return names;
  names.push(tokens[0]);
  const name = baseName(tokens[0]);
  if (name === 'ssh') names.push(...simplePrograms(tokens.slice(skipOptions(tokens, 1, OPTIONS_WITH_VALUE.ssh) + 1)));
  if (name === 'find') {
    for (const [index, token] of tokens.entries()) if (FIND_EXEC.test(token)) names.push(...simplePrograms(tokens.slice(index + 1)));
  }
  return names;
};
/**
 * The programs a shell command runs, for an "always approve" of an ordinary command; `redirect` when it also writes a
 * file. Null when one has no plain name or there are too many to read on a card (a heredoc).
 */
const commandPrograms = (command) => {
  const programs = new Set();
  for (const text of readings(command)) {
    if (/>/.test(text.replace(DEV_NULL_REDIRECT, ''))) programs.add('redirect');
    for (const segment of text.split(SEGMENT_SPLIT)) for (const name of simplePrograms(segmentTokens(segment))) programs.add(name);
  }
  const named = programs.size > 0 && programs.size <= MAX_NAMED_PROGRAMS && [...programs].every((program) => PROGRAM_NAME.test(program));
  return named ? [...programs].sort() : null;
};

const classifyReading = (text) => {
  const found = [];
  if (EMPTYING_TEE.test(text)) found.push(irreversible('delete-empty-file'));
  let remote = false;
  for (const segment of text.split(SEGMENT_SPLIT)) {
    if (EMPTYING_REDIRECT.test(segment.replace(DEV_NULL_REDIRECT, ''))) found.push(irreversible('delete-empty-file'));
    const tokens = segmentTokens(segment);
    found.push(classifyTokens(tokens, remote));
    // Quotes were ignored when splitting, so what follows an ssh command on the line may still run remotely.
    const program = unwrap(tokens).tokens[0];
    if (program && baseName(program) === 'ssh') remote = true;
  }
  return combine(found);
};

const classifyCommand = (command) => combine([
  DELETE_IN_TEXT.some((pattern) => pattern.test(command)) ? irreversible('delete-in-code') : null,
  ...readings(command).map(classifyReading),
]);

const patchSchema = z.union([z.string(), z.object({ patch: z.string() }).transform((value) => value.patch)]);
const patchText = (input) => patchSchema.safeParse(input?.patchText ?? input?.patch_text ?? input?.patch).data ?? null;

const classifyIrreversible = (tool, input) => {
  const toolName = tool.toLowerCase();
  const guarded = guardRule(tool, input);
  if (guarded) return irreversible(guarded);
  if (toolName === 'bash') return classifyCommand(String(input?.command ?? ''));
  if (toolName === 'write') return String(input?.content ?? '').trim() === '' ? irreversible('delete-empty-write') : null;
  if (toolName === 'apply_patch') {
    const patch = patchText(input);
    if (!patch?.trim()) return irreversible('patch-unreadable');
    return /^\*\*\* (Delete File|Move to):/m.test(patch) ? irreversible('patch-delete') : null;
  }
  const words = tool.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  if (PAYMENT_WORD.test(words)) return irreversible('payment-command');
  if (DELETE_WORD.test(words)) return irreversible('tool-delete');
  return DEPLOY_WORD.test(words) ? irreversible('tool-deploy') : null;
};

const searchableText = (tool, input) => {
  const command = z.string().safeParse(input?.command);
  return `${tool} ${command.success ? command.data : JSON.stringify(input ?? {})}`.toLowerCase();
};

/**
 * The one permission classifier. `irreversible` needs Face ID (or the on-screen button) every time; `voice`
 * may be approved by voice; `conversation` is approved automatically while a conversation grant holds and
 * needs the screen otherwise. `programs` names what an ordinary shell command runs, null when it cannot be named.
 */
export function classifyPermission({ tool, input }, { voiceApprovable = [], criticalPatterns = [] } = {}) {
  const name = String(tool ?? '');
  const text = searchableText(name, input);
  if (criticalPatterns.some((pattern) => pattern.trim() && text.includes(pattern.trim().toLowerCase()))) return irreversible('critical-pattern');
  const blocked = classifyIrreversible(name, input);
  if (blocked) return blocked;
  const programs = name.toLowerCase() === 'bash' ? commandPrograms(String(input?.command ?? '')) : undefined;
  if (isVoiceApprovable({ tool, input }, voiceApprovable)) return { tier: 'voice', rule: 'voice-allow-list', programs };
  return { tier: 'conversation', rule: 'auto', programs };
}
