import { execFile } from 'node:child_process';
import path from 'node:path';

import { LOCAL_HOST_ID } from './hosts.js';
import { canonical, expandHome } from './media.js';
import { maskSecrets } from './secret-mask.js';

const MAX_LIST_ENTRIES = 60;
const MAX_READ_BYTES = 6 * 1024;
const DEFAULT_READ_LINES = 20;
const MAX_READ_LINES = 40;
const MAX_SEARCH_FILES = 30;
const SEARCH_MATCH_LIMIT = 500;
const MAX_GIT_CHANGES = 30;
const MAX_SERVICE_LINES = 20;
const MAX_KNOWN_SERVICES = 40;
const COMMAND_TIMEOUT_MS = 8000;
const DENIED_REASON = 'bu dosya gizli bilgi taşıyabilir, okumam';
const OUTSIDE_REASON = 'bu yol izinli klasörlerin dışında';
// Key stores, credentials and the vault's Secrets folder, wherever they sit in a path.
const DENIED_SEGMENT =
  /^(?:\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.docker|\.password-store|secrets?|agent-secrets|gcloud|\.env(?:\..*)?|.*\.env|\.envrc|.*\.(?:pem|key|p12|pfx|jks|keystore|kdbx|asc)|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|secrets?\..*|.*\.secrets?|\.netrc|\.npmrc|\.pgpass|credentials(?:\.json)?|auth\.json|service-account.*\.json|voice-keys\.json|vega-hosts\.json|git-credential-endpoint\.json|relay-identity\.json|remote-clients\.json|client-pairing-sessions\.json|ui-passkeys\.json|source-control-auth\.json|git-ssh-credentials\.json)$/i;
// No leading dash: systemctl would read the name as an option (-H user@host).
const SERVICE_NAME = /^[\w@.:][\w@.: -]{0,79}$/;

const HOST_PARAMETER = { type: 'STRING', description: 'Makine adı; boşsa bu makine.' };
const PATH_DESCRIPTION = 'Tam yol ya da proje adıyla başlayan yol (ör. "zone/app/Models"). Boşsa izinli klasörler listelenir.';

export const READ_TOOLS = [
  {
    name: 'list_dir',
    description: 'Bir klasörün içini listeler (ls). Kaç öğe olduğunu count alanı söyler; sayıyı kendin sayma.',
    parameters: { type: 'OBJECT', properties: { path: { type: 'STRING', description: PATH_DESCRIPTION }, host: HOST_PARAMETER } },
  },
  {
    name: 'read_file',
    description: 'Bir metin dosyasının başını ya da sonunu okur (en çok 40 satır, 6 KB). text alanındaki satırları sırayla, kelimesi kelimesine oku; özetleme, yorum katma.',
    parameters: {
      type: 'OBJECT',
      properties: {
        path: { type: 'STRING', description: PATH_DESCRIPTION },
        host: HOST_PARAMETER,
        from: { type: 'STRING', enum: ['start', 'end'], description: 'Baştan mı sondan mı; log için end.' },
        lines: { type: 'INTEGER', description: 'Kaç satır; varsayılan 20, en çok 40.' },
      },
      required: ['path'],
    },
  },
  {
    name: 'search_files',
    description: 'Bir klasörde bir metnin geçtiği dosyaları bulur (grep -l). count dosya sayısıdır.',
    parameters: {
      type: 'OBJECT',
      properties: { text: { type: 'STRING' }, path: { type: 'STRING', description: PATH_DESCRIPTION }, host: HOST_PARAMETER },
      required: ['text', 'path'],
    },
  },
  {
    name: 'git_status',
    description: 'Bir projenin git durumunu söyler: dal, değişen dosyalar, ileride/geride commit sayısı.',
    parameters: { type: 'OBJECT', properties: { path: { type: 'STRING', description: PATH_DESCRIPTION }, host: HOST_PARAMETER }, required: ['path'] },
  },
  {
    name: 'service_status',
    description: 'Bu makinedeki bir servisin çalışıp çalışmadığını ve son log satırlarını söyler.',
    parameters: { type: 'OBJECT', properties: { name: { type: 'STRING', description: 'Servis adı.' } }, required: ['name'] },
  },
  {
    name: 'open_file',
    description: 'Bir dosyayı kullanıcının ekranındaki dosya panelinde açar. Yalnız kullanıcı "aç", "göster" derse çağır.',
    parameters: { type: 'OBJECT', properties: { path: { type: 'STRING', description: PATH_DESCRIPTION }, host: HOST_PARAMETER }, required: ['path'] },
  },
];

export const READ_TOOL_NAMES = new Set(READ_TOOLS.map((tool) => tool.name));

// OpenChamber's own settings.json holds the client token; any other settings.json is an ordinary file.
const isOpenChamberSettings = (segments) => segments.some((segment, index) => /^\.?openchamber$/i.test(segment) && /^settings\.json$/i.test(segments[index + 1] ?? ''));

export const isDeniedPath = (file) => {
  const segments = String(file ?? '').split(/[\\/]+/);
  return segments.some((segment) => DENIED_SEGMENT.test(segment)) || isOpenChamberSettings(segments);
};

const pathFlavor = (file) => (/^[a-z]:[\\/]/i.test(file) ? path.win32 : path.posix);

const within = (file, root) => {
  const flavor = pathFlavor(root);
  const relative = flavor.relative(root, file);
  return relative === '' || (!relative.startsWith('..') && !flavor.isAbsolute(relative));
};

const clampLines = (value) => Math.min(Math.max(Number.parseInt(value, 10) || DEFAULT_READ_LINES, 1), MAX_READ_LINES);

/** The asked lines of a head or tail byte window; a line the window cut in half is dropped. */
export function excerptLines(buffer, { fromEnd, cut, lines }) {
  if (buffer.includes(0)) return { ok: false, reason: 'ikili dosya, metin değil' };
  let all = buffer.toString('utf8').split('\n');
  if (cut) all = fromEnd ? all.slice(1) : all.slice(0, -1);
  if (all.at(-1) === '') all.pop();
  const wanted = clampLines(lines);
  const shown = fromEnd ? all.slice(-wanted) : all.slice(0, wanted);
  return { ok: true, lines_shown: shown.length, text: maskSecrets(shown.join('\n')), truncated: cut || all.length > shown.length };
}

const runCommand = (command, args, { cwd } = {}) =>
  new Promise((resolve) => {
    execFile(command, args, { cwd, timeout: COMMAND_TIMEOUT_MS, maxBuffer: 1 << 20 }, (error, stdout) =>
      resolve({ code: error ? (error.code ?? 1) : 0, stdout: String(stdout ?? '') }),
    );
  });

const shortServiceName = (label) =>
  label
    .replace(/^(homebrew\.mxcl\.|sh\.brew\.|application\.)/, '')
    .replace(/\.service$/, '')
    .replace(/(\.\d+)+$/, '');

/** A miss lists the services this machine has, so Gemini can retry with the name that sounds closest to what was said. */
const notFound = (name, labels) => {
  const names = labels.filter(Boolean).map(shortServiceName);
  const known = [...new Set(names.filter((label) => !label.startsWith('com.apple.')))].sort().slice(0, MAX_KNOWN_SERVICES);
  return { ok: false, reason: `${name} adında servis yok`, known };
};

// sc.exe is given no user text; the name is matched here against every service it lists.
const windowsServiceStatus = async (name, run) => {
  const { stdout } = await run('sc.exe', ['query', 'type=', 'service', 'state=', 'all']);
  const services = stdout
    .split(/^(?=SERVICE_NAME:)/m)
    .map((block) => ({
      label: /^SERVICE_NAME:\s*(.+)$/m.exec(block)?.[1].trim(),
      displayName: /^DISPLAY_NAME:\s*(.+)$/m.exec(block)?.[1].trim() ?? '',
      state: /STATE\s*:\s*\d+\s+(\w+)/.exec(block)?.[1],
    }))
    .filter((service) => service.label);
  const rows = services
    .filter((service) => `${service.label} ${service.displayName}`.toLowerCase().includes(name.toLowerCase()))
    .slice(0, MAX_SERVICE_LINES)
    .map((service) => ({ label: service.label, display_name: service.displayName, running: service.state === 'RUNNING', state: service.state }));
  if (rows.length) return { ok: true, name, count: rows.length, services: rows };
  return notFound(name, services.map((service) => service.label));
};

const serviceStatus = async (name, { platform, run }) => {
  if (!SERVICE_NAME.test(String(name ?? ''))) return { ok: false, reason: 'geçersiz servis adı' };
  if (platform === 'darwin') {
    const { stdout } = await run('launchctl', ['list']);
    const jobs = stdout
      .split('\n')
      .slice(1)
      .map((line) => line.split('\t'))
      .filter((cols) => cols[2]);
    const rows = jobs
      .filter((cols) => cols[2].toLowerCase().includes(name.toLowerCase()))
      .slice(0, MAX_SERVICE_LINES)
      .map(([pid, lastExit, label]) => ({ label, running: pid !== '-', pid: pid === '-' ? null : Number(pid), last_exit: Number(lastExit) }));
    if (rows.length) return { ok: true, name, count: rows.length, services: rows };
    return notFound(name, jobs.map((cols) => cols[2]));
  }
  if (platform === 'win32') return windowsServiceStatus(name, run);
  for (const scope of [[], ['--user']]) {
    // is-active says "inactive" for a unit that does not exist too; LoadState tells them apart.
    const load = await run('systemctl', [...scope, 'show', '--property=LoadState', '--value', name]);
    if (['', 'not-found'].includes(load.stdout.trim())) continue;
    const state = (await run('systemctl', [...scope, 'is-active', name])).stdout.trim();
    const { stdout } = await run('systemctl', [...scope, 'status', '--no-pager', `--lines=${MAX_SERVICE_LINES}`, name]);
    const lines = stdout.split('\n').filter(Boolean).slice(-MAX_SERVICE_LINES);
    return { ok: true, name, state, user: scope.length > 0, text: maskSecrets(lines.join('\n')) };
  }
  // User units are found above, so they belong in the list of names to retry with.
  const lists = await Promise.all(
    [[], ['--user']].map((scope) => run('systemctl', [...scope, 'list-units', '--type=service', '--all', '--no-legend', '--plain'])),
  );
  return notFound(name, lists.flatMap(({ stdout }) => stdout.split('\n').map((line) => line.trim().split(/\s+/)[0])));
};

const REALPATH_BATCH = 50;

/**
 * Vega's read-only tools, run by the broker for Gemini without an agent session. Every host, this one
 * included, is read through its OpenChamber file and git API. A path must sit inside one of the host's
 * roots (its projects, Vega's job directories, the vault, `readRoots` from vega-hosts.json); key stores
 * and secret files are refused by name. The check runs on the path with its symlinks resolved, by this
 * machine or by the remote server's /api/fs/realpath, so a link cannot lead outside a root or to a secret.
 */
export function createReadTools({ hosts, rootsOf, platform = process.platform, run = runCommand }) {
  const query = (params) => `?${new URLSearchParams(params)}`;

  const getJson = async (hostId, route, params) => JSON.parse(await hosts.readText(hostId, `${route}${query(params)}`));

  // The server answers at most this many paths per request (MAX_REALPATHS in fs/routes.js).
  const resolveRemote = async (hostId, paths) => {
    const unique = [...new Set(paths)];
    const resolved = new Map();
    for (let start = 0; start < unique.length; start += REALPATH_BATCH) {
      const batch = unique.slice(start, start + REALPATH_BATCH);
      const answer = (await getJson(hostId, '/api/fs/realpath', batch.map((entry) => ['path', entry]))).paths;
      batch.forEach((entry, index) => resolved.set(entry, answer[index]));
    }
    return paths.map((entry) => resolved.get(entry));
  };

  // Symlinks are resolved where the files are: here, or by the remote server; a missing path comes back null.
  const resolvePaths = async (hostId, paths) => {
    if (hostId === LOCAL_HOST_ID) return Promise.all(paths.map((entry) => canonical(expandHome(entry))));
    try {
      return await resolveRemote(hostId, paths);
    } catch {
      throw new Error(`${hosts.labelOf(hostId)} yolları denetleyemiyor; o makinenin OpenChamber'ı güncellenmeli`);
    }
  };

  const roots = async (hostId) => {
    const list = (await rootsOf(hostId)).filter((root) => root?.path);
    if (list.length === 0) return [];
    const resolved = await resolvePaths(hostId, list.map((root) => root.path));
    return list.map((root, index) => ({ ...root, path: resolved[index] })).filter((root) => root.path);
  };

  // "zone/app" means the root named zone; a full path stays as it is. A Windows host's roots use backslashes.
  const expandName = (raw, list) => {
    const [first = '', ...rest] = raw.split(/[\\/]+/).filter(Boolean);
    const root = list.find(({ label, path: rootPath }) =>
      [label, pathFlavor(rootPath).basename(rootPath)].some((name) => name?.toLowerCase() === first.toLowerCase()),
    );
    return root ? pathFlavor(root.path).join(root.path, ...rest) : null;
  };

  /** The path with its links resolved and the root it sits in, or `{ error }` when Vega may not read it. */
  const locate = async (hostId, rawPath) => {
    const list = await roots(hostId);
    const raw = String(rawPath ?? '').trim();
    if (!raw) return { error: 'yol gerekli', roots: list.map(({ label, path: rootPath }) => ({ label, path: rootPath })) };
    const isLocal = hostId === LOCAL_HOST_ID;
    const expanded = isLocal ? expandHome(raw) : raw;
    const flavor = pathFlavor(expanded);
    const absolute = flavor.isAbsolute(expanded) ? expanded : expandName(expanded, list);
    if (!absolute) return { error: 'bu adda bir proje ya da klasör tanımıyorum', roots: list.map(({ label }) => label) };
    if (isDeniedPath(absolute)) return { error: DENIED_REASON };
    const [target] = await resolvePaths(hostId, [pathFlavor(absolute).normalize(absolute)]);
    if (!target) return { error: 'böyle bir yol yok' };
    if (isDeniedPath(target)) return { error: DENIED_REASON };
    const root = list.find((entry) => within(target, entry.path));
    return root ? { path: target, root: root.path } : { error: OUTSIDE_REASON };
  };

  const listRoots = async (hostId) => {
    const list = await roots(hostId);
    return { ok: true, host: hosts.labelOf(hostId), count: list.length, roots: list.map(({ label, path: rootPath }) => `${label}: ${rootPath}`) };
  };

  const listDir = async (hostId, { path: target }) => {
    const data = await getJson(hostId, '/api/fs/list', { path: target });
    const flavor = pathFlavor(target);
    const visible = (data.entries ?? []).filter((entry) => !isDeniedPath(flavor.join(target, entry.name))).sort((a, b) => a.name.localeCompare(b.name));
    const entries = visible.slice(0, MAX_LIST_ENTRIES).map((entry) => (entry.isDirectory ? `${entry.name}/` : entry.name));
    return { ok: true, path: target, count: visible.length, entries, truncated: visible.length > entries.length };
  };

  const readFile = async (hostId, { path: target, root }, { from, lines }) => {
    const fromEnd = from === 'end';
    const range = fromEnd ? `bytes=-${MAX_READ_BYTES}` : `bytes=0-${MAX_READ_BYTES - 1}`;
    const { body, size } = await hosts.readBytes(hostId, `/api/fs/raw${query({ path: target, directory: root })}`, { Range: range });
    const window = fromEnd ? body.subarray(Math.max(0, body.length - MAX_READ_BYTES)) : body.subarray(0, MAX_READ_BYTES);
    const total = size ?? body.length;
    const excerpt = excerptLines(window, { fromEnd, cut: window.length < total, lines });
    return excerpt.ok ? { ...excerpt, path: target, from: fromEnd ? 'end' : 'start', size_bytes: total } : excerpt;
  };

  const searchFiles = async (hostId, { path: target }, { text }) => {
    const needle = String(text ?? '').trim();
    if (!needle) return { ok: false, reason: 'aranacak metin gerekli' };
    const data = await getJson(hostId, '/api/fs/find-in-files', { directory: target, query: needle, limit: String(SEARCH_MATCH_LIMIT) });
    const files = [...new Set((data.matches ?? []).map((match) => match.path))].filter((file) => !isDeniedPath(file));
    const flavor = pathFlavor(target);
    const shown = files.slice(0, MAX_SEARCH_FILES).map((file) => flavor.relative(target, file) || flavor.basename(file));
    return { ok: true, path: target, text: needle, count: files.length, files: shown, truncated: files.length > shown.length || data.stopped === 'limit' };
  };

  const gitStatus = async (hostId, { path: target }) => {
    const status = await getJson(hostId, '/api/git/status', { directory: target, mode: 'light' });
    if (status.isGitRepository === false) return { ok: false, reason: 'burası bir git deposu değil' };
    const files = status.files ?? [];
    const changes = files.slice(0, MAX_GIT_CHANGES).map((file) => `${`${file.index ?? ''}${file.working_dir ?? ''}`.trim() || '?'} ${file.path}`);
    return {
      ok: true,
      path: target,
      branch: status.current ?? null,
      ahead: status.ahead ?? 0,
      behind: status.behind ?? 0,
      count: files.length,
      changes,
      truncated: files.length > changes.length,
    };
  };

  const openFile = async (hostId, { path: target, root }) => {
    await hosts.execute(hostId, 'file.open', { path: target, directory: root });
    return { ok: true, path: target };
  };

  const byName = { list_dir: listDir, read_file: readFile, search_files: searchFiles, git_status: gitStatus, open_file: openFile };

  return {
    locate,
    /** Runs one read tool; every failure is an answer `{ ok: false, reason }` Gemini can say. */
    async run(name, args = {}, hostId = LOCAL_HOST_ID) {
      try {
        if (name === 'service_status') {
          if (hostId !== LOCAL_HOST_ID) return { ok: false, reason: 'servis durumuna yalnız bu makinede bakabiliyorum' };
          return await serviceStatus(String(args.name ?? '').trim(), { platform, run });
        }
        if (!byName[name]) return { ok: false, reason: `bilinmeyen araç: ${name}` };
        if (!hosts.has(hostId)) return { ok: false, reason: `${hostId} adında bağlı makine yok` };
        if (name === 'list_dir' && !String(args.path ?? '').trim()) return await listRoots(hostId);
        const located = await locate(hostId, args.path);
        if (located.error) return { ok: false, reason: located.error, roots: located.roots };
        return { host: hosts.labelOf(hostId), ...(await byName[name](hostId, located, args)) };
      } catch (error) {
        return { ok: false, reason: maskSecrets(error.message) };
      }
    },
  };
}
