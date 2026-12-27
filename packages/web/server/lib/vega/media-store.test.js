import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

import express from 'express';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { resolveByteRange } from '../fs/byte-range.js';
import { registerVegaMediaRoutes } from './media-routes.js';
import { createMediaStore } from './media-store.js';

const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const quiet = { warn: () => {}, info: () => {} };

let root;
let project;
let remote;
let time;
let store;
let maxKeptBytes;
const servers = [];

const listen = async (handler) => {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return `http://127.0.0.1:${server.address().port}`;
};

/** The other machine: its raw-file route, with the state a test puts it in. */
const startRemote = async () => {
  const state = { body: Buffer.from('0123456789'), ranges: true, asked: [] };
  state.url = await listen((req, res) => {
    state.asked.push(req.headers.range);
    if (!state.body) return res.writeHead(404).end();
    const range = resolveByteRange(state.ranges ? req.headers.range : undefined, state.body.length);
    if (range.kind !== 'range') return res.writeHead(200, { 'Content-Length': state.body.length }).end(state.body);
    res.writeHead(206, { 'Content-Range': `bytes ${range.start}-${range.end}/${state.body.length}` });
    return res.end(state.body.subarray(range.start, range.end + 1));
  });
  return state;
};

const createStore = () =>
  createMediaStore({
    dir: path.join(root, 'media'),
    hosts: { openRaw: (_, route, headers) => fetch(`${remote.url}${route}`, { headers }) },
    locate: async (hostId, file) => {
      if (hostId !== 'local') return { path: file, root: '/srv' };
      const real = fs.existsSync(file) ? fs.realpathSync(file) : null;
      return real?.startsWith(`${project}/`) ? { path: real, root: project } : { error: 'izinli klasörlerin dışında' };
    },
    maxKeptBytes,
    now: () => time,
    logger: quiet,
  });

beforeEach(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vega-store-')));
  project = path.join(root, 'project');
  fs.mkdirSync(project);
  remote = await startRemote();
  time = Date.now();
  maxKeptBytes = undefined;
  store = createStore();
  await store.prepare();
});

afterEach(async () => {
  for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve));
  fs.rmSync(root, { recursive: true, force: true });
});

const put = (name, body, dir = project) => {
  const file = path.join(dir, name);
  fs.writeFileSync(file, body);
  return file;
};
const bytes = async (id, start, end) => Buffer.concat(await (await (await store.open(id)).stream({ start, end })).toArray());

describe('shown files', () => {
  it('describes a file by id without its path and streams a part of it', async () => {
    const { item } = await store.register('local', put('shot.png', PIXEL));
    expect(item).toMatchObject({ kind: 'image', name: 'shot.png', mime: 'image/png', size: PIXEL.length, width: 1, height: 1 });
    expect(JSON.stringify(item)).not.toContain(root);
    expect(await bytes(item.id, 1, 3)).toEqual(PIXEL.subarray(1, 4));
  });

  it('refuses a path outside, an unknown id and a link that replaced the file', async () => {
    expect(await store.register('local', put('x.png', PIXEL, root))).toEqual({ error: 'izinli klasörlerin dışında' });
    const file = put('shot.png', PIXEL);
    const { item } = await store.register('local', file);
    fs.rmSync(file);
    fs.symlinkSync(path.join(root, 'x.png'), file);
    await expect(store.open(item.id)).rejects.toMatchObject({ status: 410, code: 'gone' });
    await expect(store.open('../../x')).rejects.toMatchObject({ status: 410 });
  });

  it('shows what a session keeps with its prompt from its own machine, once', async () => {
    remote.body = PIXEL;
    const route = '/api/session/ses_1/attachment/f1';
    const { item } = await store.registerAttachment('msi', route, '../a.png');
    expect(item).toMatchObject({ kind: 'image', mime: 'image/png', width: 1 });
    expect(item.name).not.toContain('/');
    const asked = remote.asked.length;
    expect((await store.registerAttachment('msi', route, 'a.png')).item.id).toBe(item.id);
    expect(remote.asked).toHaveLength(asked);
    expect(await bytes(item.id, 1, 3)).toEqual(PIXEL.subarray(1, 4));
    // This machine's own sessions keep theirs behind the same route, not at a path.
    expect((await store.registerAttachment('local', route, 'a.png')).item.kind).toBe('image');
    remote.body = null;
    expect((await store.registerAttachment('msi', `${route}2`, 'b.png')).error).toEqual(expect.any(String));
  });

  it('does not follow a link out of the output folder', async () => {
    fs.symlinkSync(put('x.png', PIXEL, root), path.join(store.outDir, 'x.png'));
    expect(await store.register('local', path.join(store.outDir, 'x.png'))).toEqual({ error: 'izinli klasörlerin dışında' });
  });

  it('refuses a text file with a key in it, also when the key came later', async () => {
    const key = `ghp_${'a1B2'.repeat(9)}`;
    expect((await store.register('local', put('keys.txt', `token ${key}`))).error).toMatch(/gösteremem/);
    const file = put('notes.txt', 'temiz');
    const { item } = await store.register('local', file);
    fs.writeFileSync(file, `token ${key}`);
    await expect(store.open(item.id)).rejects.toMatchObject({ status: 403, code: 'refused' });
  });

  it('reads a file on another machine by range and tells gone from unreachable', async () => {
    const { item } = await store.register('pi5', '/srv/clip.mp4');
    expect(item).toMatchObject({ kind: 'video', size: 10 });
    expect((await bytes(item.id, 2, 4)).toString()).toBe('234');
    remote.ranges = false;
    await expect(bytes(item.id, 2, 4)).rejects.toMatchObject({ status: 502 });
    remote.body = null;
    await expect(store.open(item.id)).rejects.toMatchObject({ status: 410 });
    remote.url = 'http://127.0.0.1:1';
    await expect(store.open(item.id)).rejects.toMatchObject({ status: 502, code: 'unreachable' });
  });

  it('keeps what a chat shows for months and leaves shown files where they are when room runs out', async () => {
    const shown = put('shot.png', PIXEL);
    await store.register('local', shown);
    const older = put('older.png', PIXEL, store.outDir);
    const newer = put('newer.png', PIXEL, store.outDir);
    fs.utimesSync(older, 1, 1);
    const { item } = await store.register('local', older);
    time += 200 * 24 * 60 * 60 * 1000;
    await store.prepare();
    expect((await bytes(item.id)).length).toBe(PIXEL.length);

    maxKeptBytes = PIXEL.length;
    store = createStore();
    await store.prepare();
    expect([shown, older, newer].map((file) => fs.existsSync(file))).toEqual([true, false, true]);
    await expect(store.open(item.id)).rejects.toMatchObject({ status: 410, code: 'gone' });
  });
});

describe('sent files', () => {
  it('goes on from what arrived while the dropped connection still looks alive', async () => {
    const store = createStore();
    const { id } = await store.begin({ name: 'ekran.png', size: PIXEL.length });
    const dead = new Readable({ read() {} });
    dead.push(PIXEL.subarray(0, 20));
    const first = store.append(id, 0, dead).catch((error) => error.name);
    await new Promise((resolve) => { setTimeout(resolve, 50); });
    await expect(store.append(id, 0, Readable.from([PIXEL]))).rejects.toMatchObject({ code: 'offset', extra: { offset: 20 } });
    expect(await first).toBe('AbortError');
    expect(await store.append(id, 20, Readable.from([PIXEL.subarray(20)]))).toMatchObject({ offset: PIXEL.length, item: { size: PIXEL.length } });
  });

  it('takes a file in parts and goes on where the connection broke', async () => {
    const { id } = await store.begin({ name: '../../fiş "1".png', size: PIXEL.length });
    expect(await store.append(id, 0, Readable.from([PIXEL.subarray(0, 20)]))).toEqual({ id, offset: 20 });
    expect(await store.received([id])).toEqual([]);
    await expect(store.open(id)).rejects.toMatchObject({ status: 410 });
    await expect(store.append(id, 0, Readable.from([PIXEL]))).rejects.toMatchObject({ status: 409, code: 'offset', extra: { offset: 20 } });
    const done = await store.append(id, 20, Readable.from([PIXEL.subarray(20)]));
    expect(done.item).toMatchObject({ id, kind: 'image', name: 'fiş 1.png', width: 1 });
    const [{ path: file }] = await store.received([id]);
    expect(path.dirname(file)).toBe(path.join(root, 'media', 'in'));
    expect(fs.readFileSync(file)).toEqual(PIXEL);
    // The answer to the last part may be the one that got lost.
    expect((await store.append(id, PIXEL.length, Readable.from([]))).item).toEqual(done.item);
  });

  it('refuses an empty, a huge and an overlong file', async () => {
    await expect(store.begin({ name: 'a', size: 0 })).rejects.toMatchObject({ status: 400 });
    await expect(store.begin({ name: 'a', size: 300 * 1024 * 1024 })).rejects.toMatchObject({ status: 413 });
    const { id } = await store.begin({ name: 'a.txt', size: 3 });
    await expect(store.append(id, 0, Readable.from([Buffer.from('12345')]))).rejects.toMatchObject({ status: 413 });
  });
});

describe('the media route', () => {
  const serve = async (media = async () => store) => {
    const app = express();
    app.use(express.urlencoded({ extended: true }));
    registerVegaMediaRoutes(app, { getVegaRuntime: () => ({ media }), logger: quiet });
    return `${await listen(app)}/api/vega/media`;
  };

  it('answers ranges, HEAD and a range past the end', async () => {
    const url = await serve();
    const { item } = await store.register('local', put('shot.png', PIXEL));
    const part = await fetch(`${url}/${item.id}`, { headers: { Range: 'bytes=1-3' } });
    expect([part.status, part.headers.get('content-range'), part.headers.get('content-type')]).toEqual([206, `bytes 1-3/${PIXEL.length}`, 'image/png']);
    expect(Buffer.from(await part.arrayBuffer())).toEqual(PIXEL.subarray(1, 4));
    expect(part.headers.get('content-security-policy')).toContain('sandbox');
    const head = await fetch(`${url}/${item.id}`, { method: 'HEAD' });
    expect([head.status, head.headers.get('content-length'), head.headers.get('etag')]).toEqual([200, String(PIXEL.length), part.headers.get('etag')]);
    expect((await fetch(`${url}/${item.id}`, { headers: { Range: 'bytes=999-' } })).status).toBe(416);
  });

  it('tells a deleted file from a stopped Vega', async () => {
    const url = await serve();
    const file = put('shot.png', PIXEL);
    const { item } = await store.register('local', file);
    fs.rmSync(file);
    const gone = await fetch(`${url}/${item.id}`);
    expect([gone.status, await gone.json()]).toEqual([410, { error: 'Bu dosya artık yok.', code: 'gone' }]);
    expect((await fetch(`${await serve(async () => null)}/${item.id}`)).status).toBe(503);
  });

  it('takes a file in parts', async () => {
    const url = await serve();
    const { id } = await (await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'a.png', size: PIXEL.length }) })).json();
    const send = async (offset, body) => {
      const response = await fetch(`${url}/${id}?offset=${offset}`, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body });
      return [response.status, await response.json()];
    };
    expect(await send(0, PIXEL.subarray(0, 30))).toEqual([200, { id, offset: 30 }]);
    expect(await send(0, PIXEL.subarray(0, 30))).toMatchObject([409, { code: 'offset', offset: 30 }]);
    expect(await send(30, PIXEL.subarray(30))).toMatchObject([200, { item: { id, kind: 'image' } }]);
  });
});
