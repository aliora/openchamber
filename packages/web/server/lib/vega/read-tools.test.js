import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { READ_TOOL_NAMES, createReadTools, isDeniedPath, excerptLines } from './read-tools.js';

const tempTree = () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vega-read-')));
  const project = path.join(root, 'gate');
  const outside = path.join(root, 'outside');
  fs.mkdirSync(path.join(project, 'storage', 'logs'), { recursive: true });
  fs.mkdirSync(path.join(project, 'Secrets'));
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(project, 'README.md'), ['# Gate', 'satır 2', 'satır 3', 'satır 4', 'satır 5', 'satır 6'].join('\n'));
  fs.writeFileSync(path.join(project, '.env'), 'DB_PASSWORD=hunter2');
  fs.writeFileSync(path.join(project, 'id_ed25519'), 'key');
  fs.writeFileSync(path.join(project, 'Secrets', 'bank.md'), 'iban');
  fs.writeFileSync(path.join(project, 'storage', 'logs', 'app.log'), ['boot', 'token=abc123secret', 'ERROR db down'].join('\n'));
  fs.writeFileSync(path.join(project, 'blob.bin'), Buffer.from([1, 0, 2]));
  fs.writeFileSync(path.join(outside, 'notes.txt'), 'dışarıda');
  fs.symlinkSync(outside, path.join(project, 'escape'));
  return { root, project, outside };
};

const params = (route) => Object.fromEntries(new URL(route, 'http://host').searchParams);

const walk = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) return [];
    return entry.isDirectory() ? walk(full) : [full];
  });

/** The host API Vega reads through, answered from this machine's disk the way an OpenChamber server would. */
const diskHosts = ({ remote = {}, realpathRoute = true } = {}) => {
  const opened = [];
  const routes = {
    '/api/fs/list': ({ path: dir }) => ({
      path: dir,
      entries: fs.readdirSync(dir, { withFileTypes: true }).map((entry) => ({ name: entry.name, isDirectory: entry.isDirectory() })),
    }),
    '/api/fs/find-in-files': ({ directory, query }) => ({
      matches: walk(directory)
        .filter((file) => fs.readFileSync(file, 'utf8').includes(query))
        .map((file) => ({ path: file, line: 1 })),
    }),
    '/api/git/status': () => ({ current: 'main', ahead: 2, behind: 0, files: [{ path: 'a.js', index: 'M', working_dir: ' ' }, { path: 'b.js', index: '?', working_dir: '?' }] }),
  };
  return {
    opened,
    has: (id) => id === 'local' || Boolean(remote[id]),
    labelOf: (id) => (id === 'local' ? 'Mac' : id),
    readText: vi.fn(async (hostId, route) => {
      const url = new URL(route, 'http://host');
      if (url.pathname !== '/api/fs/realpath') return JSON.stringify(routes[url.pathname](params(route)));
      if (!realpathRoute) throw new Error('Not found');
      // A remote root that is not on this disk (D:\\dev) stands for itself.
      const resolve = (entry) => (fs.existsSync(entry) ? fs.realpathSync(entry) : /^[a-z]:\\|^\/home\/pi5/i.test(entry) ? entry : null);
      const asked = url.searchParams.getAll('path');
      if (asked.length > 50) throw new Error('HTTP 400');
      return JSON.stringify({ paths: asked.map(resolve) });
    }),
    readBytes: vi.fn(async (hostId, route, { Range }) => {
      const whole = fs.readFileSync(params(route).path);
      const [, start, end] = /bytes=(\d*)-(\d*)/.exec(Range);
      const body = start === '' ? whole.subarray(Math.max(0, whole.length - Number(end))) : whole.subarray(Number(start), Number(end) + 1);
      return { body, size: whole.length };
    }),
    execute: vi.fn(async (hostId, action, input) => {
      opened.push({ hostId, action, input });
      return {};
    }),
  };
};

const setup = ({ roots, remote, platform = 'darwin', run, realpathRoute } = {}) => {
  const hosts = diskHosts({ remote, realpathRoute });
  const tools = createReadTools({ hosts, rootsOf: async (hostId) => (hostId === 'local' ? roots : (remote?.[hostId] ?? [])), platform, run });
  return { hosts, tools };
};

describe('denied paths', () => {
  it('refuses key stores, env files and the vault secrets folder by name', () => {
    for (const file of ['/p/.env', '/p/.env.production', '/home/u/.ssh/config', '/v/Secrets/bank.md', '/p/server.pem', '/p/id_rsa.pub', '/u/.config/gcloud/a', '/p/secrets.json'])
      expect(isDeniedPath(file), file).toBe(true);
    for (const file of ['/p/README.md', '/p/environment.ts', '/p/keyboard.js', '/p/secret-scan.md', '/p/.vscode/settings.json', '/p/env.ts'])
      expect(isDeniedPath(file), file).toBe(false);
  });

  it('refuses any *.env file, direnv files and the files where OpenChamber and Vega keep keys', () => {
    for (const file of [
      '/u/.config/agent-secrets/shared.env',
      '/p/prod.env',
      '/p/.envrc',
      '/u/.config/openchamber/vega/voice-keys.json',
      '/u/.config/openchamber/vega-hosts.json',
      '/u/.config/openchamber/settings.json',
      'C:\\Users\\a\\.config\\openchamber\\settings.json',
      '/u/.config/openchamber/relay-identity.json',
      '/u/.config/openchamber/git-credential-endpoint.json',
      '/u/.config/openchamber/remote-clients.json',
      '/u/.config/openchamber/client-pairing-sessions.json',
      '/u/.config/openchamber/ui-passkeys.json',
      '/p/service-account-prod.json',
    ])
      expect(isDeniedPath(file), file).toBe(true);
  });
});

describe('excerptLines', () => {
  it('drops the line a byte window cut in half and masks secrets', () => {
    const excerpt = excerptLines(Buffer.from('a\nb\ntoken=abcdef\nyar'), { fromEnd: false, cut: true, lines: 10 });
    expect(excerpt).toEqual({ ok: true, lines_shown: 3, text: 'a\nb\ntoken=***', truncated: true });
    expect(excerptLines(Buffer.from('rt\nx\ny\n'), { fromEnd: true, cut: true, lines: 1 })).toMatchObject({ text: 'y', lines_shown: 1 });
    expect(excerptLines(Buffer.from([0, 1]), { lines: 1 })).toEqual({ ok: false, reason: 'ikili dosya, metin değil' });
  });
});

describe('createReadTools on this machine', () => {
  it('lists a folder by project name, with the count from the tool and without secret files', async () => {
    const { project } = tempTree();
    const { tools } = setup({ roots: [{ label: 'gate', path: project }] });
    const result = await tools.run('list_dir', { path: 'gate' });
    expect(result).toEqual({
      ok: true,
      host: 'Mac',
      path: project,
      count: 4,
      entries: ['blob.bin', 'escape', 'README.md', 'storage/'],
      truncated: false,
    });
  });

  it('caps a long listing at 60 entries and says so', async () => {
    const { project } = tempTree();
    const many = path.join(project, 'many');
    fs.mkdirSync(many);
    for (let index = 0; index < 75; index += 1) fs.writeFileSync(path.join(many, `f${String(index).padStart(2, '0')}.txt`), '');
    const { tools } = setup({ roots: [{ label: 'gate', path: project }] });
    expect(await tools.run('list_dir', { path: many })).toMatchObject({ count: 75, truncated: true, entries: expect.arrayContaining(['f00.txt']) });
    expect((await tools.run('list_dir', { path: many })).entries).toHaveLength(60);
  });

  it('lists the allowed roots when no path is given', async () => {
    const { project } = tempTree();
    const { tools } = setup({ roots: [{ label: 'gate', path: project }] });
    expect(await tools.run('list_dir', {})).toEqual({ ok: true, host: 'Mac', count: 1, roots: [`gate: ${project}`] });
  });

  it('refuses paths outside the roots, through .. and through a symlink', async () => {
    const { project, outside } = tempTree();
    const { tools, hosts } = setup({ roots: [{ label: 'gate', path: project }] });
    for (const target of [path.join(outside, 'notes.txt'), path.join(project, '..', 'outside', 'notes.txt'), path.join(project, 'escape', 'notes.txt')]) {
      expect(await tools.run('read_file', { path: target })).toEqual({ ok: false, reason: 'bu yol izinli klasörlerin dışında' });
    }
    expect(hosts.readBytes).not.toHaveBeenCalled();
  });

  it('refuses secret files even inside a root', async () => {
    const { project } = tempTree();
    const { tools, hosts } = setup({ roots: [{ label: 'gate', path: project }] });
    for (const target of ['gate/.env', 'gate/id_ed25519', 'gate/Secrets/bank.md']) {
      expect(await tools.run('read_file', { path: target })).toMatchObject({ ok: false, reason: 'bu dosya gizli bilgi taşıyabilir, okumam' });
    }
    expect(hosts.readBytes).not.toHaveBeenCalled();
  });

  it('reads the head or the tail of a file through the host, masked', async () => {
    const { project } = tempTree();
    const { tools, hosts } = setup({ roots: [{ label: 'gate', path: project }] });
    expect(await tools.run('read_file', { path: 'gate/README.md', lines: 2 })).toMatchObject({ ok: true, text: '# Gate\nsatır 2', lines_shown: 2, truncated: true, from: 'start' });
    expect(await tools.run('read_file', { path: path.join(project, 'storage/logs/app.log'), from: 'end', lines: 2 })).toMatchObject({
      ok: true,
      text: 'token=***\nERROR db down',
      from: 'end',
    });
    expect(hosts.readBytes.mock.calls[0][1]).toBe(`/api/fs/raw?${new URLSearchParams({ path: path.join(project, 'README.md'), directory: project })}`);
    expect(await tools.run('read_file', { path: 'gate/blob.bin' })).toMatchObject({ ok: false, reason: 'ikili dosya, metin değil' });
  });

  it('finds files that contain a text, without secret files, and counts them', async () => {
    const { project } = tempTree();
    const { tools } = setup({ roots: [{ label: 'gate', path: project }] });
    fs.writeFileSync(path.join(project, 'db.md'), 'db down notları');
    const result = await tools.run('search_files', { path: 'gate', text: 'db down' });
    expect(result).toMatchObject({ ok: true, count: 2, truncated: false });
    expect(result.files.sort()).toEqual(['db.md', 'storage/logs/app.log']);
  });

  it('tells the git branch and changes', async () => {
    const { project } = tempTree();
    const { tools } = setup({ roots: [{ label: 'gate', path: project }] });
    expect(await tools.run('git_status', { path: 'gate' })).toMatchObject({ ok: true, branch: 'main', ahead: 2, count: 2, changes: ['M a.js', '?? b.js'] });
  });

  it('opens a file in the file panel only inside a root', async () => {
    const { project, outside } = tempTree();
    const { tools, hosts } = setup({ roots: [{ label: 'gate', path: project }] });
    expect(await tools.run('open_file', { path: 'gate/README.md' })).toMatchObject({ ok: true });
    expect(await tools.run('open_file', { path: path.join(outside, 'notes.txt') })).toMatchObject({ ok: false });
    expect(hosts.opened).toEqual([{ hostId: 'local', action: 'file.open', input: { path: path.join(project, 'README.md'), directory: project } }]);
  });

  it('answers an unknown name with the roots it knows', async () => {
    const { project } = tempTree();
    const { tools } = setup({ roots: [{ label: 'gate', path: project }] });
    expect(await tools.run('list_dir', { path: 'zone' })).toEqual({ ok: false, reason: 'bu adda bir proje ya da klasör tanımıyorum', roots: ['gate'] });
  });
});

describe('createReadTools on a remote host', () => {
  it('checks the path against the remote roots, Windows paths too', async () => {
    const { tools, hosts } = setup({ remote: { msi: [{ label: 'gate', path: 'D:\\dev\\gate' }], pi5: [{ label: 'bots', path: '/home/pi5/bots' }] } });
    expect(await tools.run('read_file', { path: 'D:\\dev\\other\\a.txt' }, 'msi')).toEqual({ ok: false, reason: 'bu yol izinli klasörlerin dışında' });
    expect(await tools.run('read_file', { path: '/home/pi5/bots/../.ssh/config' }, 'pi5')).toMatchObject({ ok: false });
    expect(await tools.run('read_file', { path: '/home/pi5/other/x' }, 'pi5')).toEqual({ ok: false, reason: 'bu yol izinli klasörlerin dışında' });
    expect(hosts.readBytes).not.toHaveBeenCalled();
    expect(await tools.run('git_status', { path: 'nowhere' }, 'mac-mini')).toEqual({ ok: false, reason: 'mac-mini adında bağlı makine yok' });
  });

  it('follows a remote symlink before the root and secret checks', async () => {
    const { project, outside } = tempTree();
    fs.writeFileSync(path.join(outside, 'id_rsa'), 'PRIVATE-KEY-OUTSIDE-ROOT');
    fs.symlinkSync(path.join(outside, 'id_rsa'), path.join(project, 'readme-link.txt'));
    fs.symlinkSync(path.join(outside, 'notes.txt'), path.join(project, 'notes-link.txt'));
    fs.symlinkSync(path.join(project, '.env'), path.join(project, 'config-copy.txt'));
    const { tools, hosts } = setup({ remote: { pi5: [{ label: 'proj', path: project }] } });

    expect(await tools.run('read_file', { path: 'proj/readme-link.txt' }, 'pi5')).toEqual({ ok: false, reason: 'bu dosya gizli bilgi taşıyabilir, okumam' });
    expect(await tools.run('read_file', { path: 'proj/config-copy.txt' }, 'pi5')).toEqual({ ok: false, reason: 'bu dosya gizli bilgi taşıyabilir, okumam' });
    expect(await tools.run('read_file', { path: 'proj/notes-link.txt' }, 'pi5')).toEqual({ ok: false, reason: 'bu yol izinli klasörlerin dışında' });
    for (const name of ['list_dir', 'search_files', 'git_status', 'open_file']) {
      expect(await tools.run(name, { path: 'proj/escape', text: 'dışarıda' }, 'pi5')).toEqual({ ok: false, reason: 'bu yol izinli klasörlerin dışında' });
    }
    expect(hosts.readBytes).not.toHaveBeenCalled();
    expect(hosts.opened).toEqual([]);
    expect(await tools.run('read_file', { path: 'proj/README.md', lines: 1 }, 'pi5')).toMatchObject({ ok: true, host: 'pi5', text: '# Gate' });
  });

  it('refuses a remote host whose server cannot resolve paths', async () => {
    const { project } = tempTree();
    const { tools, hosts } = setup({ remote: { pi5: [{ label: 'proj', path: project }] }, realpathRoute: false });
    expect(await tools.run('read_file', { path: 'proj/README.md' }, 'pi5')).toEqual({ ok: false, reason: "pi5 yolları denetleyemiyor; o makinenin OpenChamber'ı güncellenmeli" });
    expect(hosts.readBytes).not.toHaveBeenCalled();
  });

  it('reads on a remote host with more than 50 roots, duplicates among them', async () => {
    const { project } = tempTree();
    const many = Array.from({ length: 70 }, (_, index) => ({ label: `extra-${index}`, path: `/home/pi5/extra-${index % 60}` }));
    const { tools, hosts } = setup({ remote: { pi5: [...many, { label: 'proj', path: project }, { label: 'proj-again', path: project }] } });
    expect(await tools.run('read_file', { path: 'proj/README.md', lines: 1 }, 'pi5')).toMatchObject({ ok: true, host: 'pi5', text: '# Gate' });
    const asked = hosts.readText.mock.calls.filter(([, route]) => route.startsWith('/api/fs/realpath')).map(([, route]) => new URL(route, 'http://host').searchParams.getAll('path').length);
    expect(Math.max(...asked)).toBeLessThanOrEqual(50);
  });

  it('expands a root name on a Windows host with either separator', async () => {
    const { tools, hosts } = setup({ remote: { msi: [{ label: 'gate-proj', path: 'D:\\dev\\gate' }] } });
    expect(await tools.run('open_file', { path: 'gate/README.md' }, 'msi')).toEqual({ host: 'msi', ok: true, path: 'D:\\dev\\gate\\README.md' });
    expect(await tools.run('open_file', { path: 'gate-proj\\docs\\a.md' }, 'msi')).toEqual({ host: 'msi', ok: true, path: 'D:\\dev\\gate\\docs\\a.md' });
    expect(hosts.opened.map(({ input }) => input.directory)).toEqual(['D:\\dev\\gate', 'D:\\dev\\gate']);
  });

  it('looks at services only on this machine', async () => {
    const { tools } = setup({ remote: { pi5: [] } });
    expect(await tools.run('service_status', { name: 'gate' }, 'pi5')).toEqual({ ok: false, reason: 'servis durumuna yalnız bu makinede bakabiliyorum' });
  });
});

describe('service_status', () => {
  it('reads launchd jobs on macOS', async () => {
    const run = vi.fn(async () => ({ code: 0, stdout: 'PID\tStatus\tLabel\n123\t0\tdev.openchamber.server\n-\t78\tcom.other\n' }));
    const { tools } = setup({ platform: 'darwin', run });
    expect(await tools.run('service_status', { name: 'openchamber' })).toEqual({
      ok: true,
      name: 'openchamber',
      count: 1,
      services: [{ label: 'dev.openchamber.server', running: true, pid: 123, last_exit: 0 }],
    });
    expect(await tools.run('service_status', { name: 'redis; rm -rf /' })).toEqual({ ok: false, reason: 'geçersiz servis adı' });
    expect(await tools.run('service_status', { name: '-H user@host' })).toEqual({ ok: false, reason: 'geçersiz servis adı' });
  });

  it('lists the services this machine has when the name matches none', async () => {
    const run = vi.fn(async () => ({
      code: 0,
      stdout: 'PID\tStatus\tLabel\n1\t0\thomebrew.mxcl.redis\n-\t0\tio.tailscale.ipn.macsys\n2\t0\tcom.apple.Finder\n3\t0\thomebrew.mxcl.redis\n4\t0\tapplication.com.apple.Terminal.1152921500311914148\n-\t0\tapplication.io.tailscale.ipn.macsys.197788035.1\n',
    }));
    const { tools } = setup({ platform: 'darwin', run });
    expect(await tools.run('service_status', { name: 'tails jale' })).toEqual({
      ok: false,
      reason: 'tails jale adında servis yok',
      known: ['io.tailscale.ipn.macsys', 'redis'],
    });
  });

  it('lists the systemd units when no unit has the name', async () => {
    const run = vi.fn(async (command, args) => {
      if (args.includes('show')) return { code: 0, stdout: 'not-found\n' };
      if (args.includes('is-active')) return { code: 4, stdout: 'inactive\n' };
      if (args.includes('--user')) return { code: 0, stdout: 'vega-relay.service loaded active running Vega relay\n' };
      return { code: 0, stdout: 'nginx.service loaded active running nginx\nssh.service loaded active running OpenSSH\n' };
    });
    const { tools } = setup({ platform: 'linux', run });
    expect(await tools.run('service_status', { name: 'gate' })).toEqual({ ok: false, reason: 'gate adında servis yok', known: ['nginx', 'ssh', 'vega-relay'] });
    expect(run.mock.calls.some(([, args]) => args.includes('status'))).toBe(false);
  });

  it('reads systemd units on Linux, system first then the user manager, masked', async () => {
    const run = vi.fn(async (command, args) => {
      const user = args[0] === '--user';
      if (args.includes('show')) return { code: 0, stdout: user ? 'loaded\n' : 'not-found\n' };
      if (args.includes('is-active')) return { code: 0, stdout: 'active\n' };
      return { code: 0, stdout: '● gate.service\n   Active: active (running)\n  gate --password=hunter2\n' };
    });
    const { tools } = setup({ platform: 'linux', run });
    expect(await tools.run('service_status', { name: 'gate' })).toEqual({
      ok: true,
      name: 'gate',
      state: 'active',
      user: true,
      text: '● gate.service\n   Active: active (running)\n  gate --password=***',
    });
  });

  it('says a stopped systemd unit is inactive', async () => {
    const run = vi.fn(async (command, args) => {
      if (args.includes('show')) return { code: 0, stdout: 'loaded\n' };
      if (args.includes('is-active')) return { code: 3, stdout: 'inactive\n' };
      return { code: 3, stdout: '○ nginx.service\n   Active: inactive (dead)\n' };
    });
    const { tools } = setup({ platform: 'linux', run });
    expect(await tools.run('service_status', { name: 'nginx' })).toMatchObject({ ok: true, state: 'inactive', user: false });
  });

  it('reads Windows services from sc.exe without passing it the name', async () => {
    const stdout = [
      'SERVICE_NAME: OpenChamber',
      'DISPLAY_NAME: OpenChamber Server',
      '        TYPE               : 10  WIN32_OWN_PROCESS',
      '        STATE              : 4  RUNNING',
      '',
      'SERVICE_NAME: Spooler',
      'DISPLAY_NAME: Print Spooler',
      '        STATE              : 1  STOPPED',
      '',
    ].join('\r\n');
    const run = vi.fn(async () => ({ code: 0, stdout }));
    const { tools } = setup({ platform: 'win32', run });
    expect(await tools.run('service_status', { name: 'openchamber' })).toEqual({
      ok: true,
      name: 'openchamber',
      count: 1,
      services: [{ label: 'OpenChamber', display_name: 'OpenChamber Server', running: true, state: 'RUNNING' }],
    });
    expect(await tools.run('service_status', { name: 'print' })).toMatchObject({ ok: true, services: [{ label: 'Spooler', running: false }] });
    expect(await tools.run('service_status', { name: 'herd' })).toEqual({ ok: false, reason: 'herd adında servis yok', known: ['OpenChamber', 'Spooler'] });
    expect(run.mock.calls.every(([command, args]) => command === 'sc.exe' && !args.includes('herd'))).toBe(true);
  });
});

it('names every read tool once', () => {
  expect([...READ_TOOL_NAMES]).toEqual(['list_dir', 'read_file', 'search_files', 'git_status', 'service_status', 'open_file']);
});
