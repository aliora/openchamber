import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { internalAuthHeaders } from '../ui-auth/internal-credential.js';
import { reviewCard, startFakeReviewService } from './fake-review-service.js';
import { registerVegaVideoReviewRoutes } from './video-review-routes.js';
import { createVideoReview } from './video-review.js';

const SHA = 'a'.repeat(64);
const PHONE = { label: 'Telefon', authMethod: 'pairing', clientKind: 'mobile', devicePlatform: 'ios' };
const CLIENTS = {
  phone: PHONE,
  desktop: { authMethod: 'desktop-local', clientKind: 'desktop', devicePlatform: 'macos' },
  server: { authMethod: 'pairing', clientKind: 'desktop', devicePlatform: 'linux' },
  browser: { authMethod: 'password', clientKind: 'mobile', devicePlatform: 'ios' },
};
const AS_PHONE = { Authorization: 'Bearer phone' };
const approval = { story: 'ornek', decision: 'approve', sha: SHA, turn: 0 };

let folder;
let keyFile;
let service;
let stops;
let logger;

beforeEach(async () => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'video-review-'));
  keyFile = path.join(folder, 'hikaye-review.key');
  fs.writeFileSync(keyFile, 'first-key\n');
  service = await startFakeReviewService({ key: 'first-key', cards: [reviewCard()] });
  stops = [service.stop];
  logger = { warn: vi.fn() };
});
afterEach(async () => {
  for (const stop of stops) await stop();
  fs.rmSync(folder, { recursive: true, force: true });
});

const start = async ({ scope = 'local', reviews = createVideoReview({ keyFile, url: service.url }) } = {}) => {
  const app = express();
  registerVegaVideoReviewRoutes(app, {
    tunnelAuthController: { classifyRequestScope: () => scope },
    remoteClientAuthRuntime: { authenticateBearerToken: async (token) => (CLIENTS[token] ? { ok: true, client: CLIENTS[token] } : null) },
    getVegaRuntime: () => ({ videoReviews: async () => reviews }),
    logger,
  });
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  stops.push(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  const url = `http://127.0.0.1:${server.address().port}/api/vega/reviews`;
  const get = (suffix = '', headers = AS_PHONE, method = 'GET') => fetch(`${url}${suffix}`, { method, headers });
  const decide = (body, headers = AS_PHONE) =>
    fetch(`${url}/decision`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { url, get, decide };
};

describe('/api/vega/reviews', () => {
  it('gives the phone the lists, with only the fields it knows', async () => {
    const { get } = await start();
    const board = await (await get()).json();
    expect(board).toMatchObject({ waiting: [{ story: 'ornek', sha: SHA, turn: 0 }], approved: [], note_limit: 1000 });
    expect(board.waiting[0]).not.toHaveProperty('extra');
  });

  it('names the video of stuck work and keeps the lists when an entry is unreadable', async () => {
    const text = 'Yayın saati geçti, videonun açık olduğu görülemedi';
    service.uploads = [{ story: 'eski', title: 'Eski hikâye', state: 'scheduled' }, { story: 'yarim' }];
    service.stuck = [{ story: 'eski', text, detail: 'exit 1' }, { story: 'ornek', text }, { story: 'yarim', text }, { story: '', text }, { story: 'eski' }];
    const { get } = await start();
    const board = await (await get()).json();
    expect(board.stuck).toEqual([
      { story: 'eski', title: 'Eski hikâye', text },
      { story: 'ornek', title: 'Örnek hikâye', text },
      { story: 'yarim', title: 'yarim', text },
      { story: '', title: '', text },
    ]);
    expect(board.waiting).toHaveLength(1);
    expect(board).not.toHaveProperty('uploads');
    service.stuck = undefined;
    expect(await (await get()).json()).toMatchObject({ waiting: [{ story: 'ornek' }], stuck: [] });
  });

  it('decides, takes it back and answers with the new lists', async () => {
    const { decide } = await start();
    expect(await (await decide(approval)).json()).toMatchObject({ waiting: [], approved: [{ turn: 1, undoable: true }] });
    expect(await (await decide({ ...approval, decision: 'undo', turn: 1 })).json()).toMatchObject({ waiting: [{ turn: 2 }] });
    expect(service.decisions).toEqual([{ ...approval, note: '' }, { ...approval, decision: 'undo', turn: 1, note: '' }]);
  });

  it('passes the question on only when the phone answered it, and only one it knows', async () => {
    service.cards = [reviewCard({ question: 'publish', publish_at: 1_800_000_000 }), reviewCard({ story: 'baska', question: 'sell', publish_at: null })];
    const { get, decide } = await start();
    const { waiting, ...lists } = await (await get()).json();
    expect(Object.keys(lists).sort()).toEqual(['approved', 'fix', 'note_limit', 'stuck', 'trash']);
    expect(waiting[0]).toMatchObject({ question: 'publish', publish_at: 1_800_000_000 });
    expect(waiting[1]).not.toHaveProperty('question');
    expect(waiting[1]).not.toHaveProperty('publish_at');
    // An app from before the question approves the same card, which goes on waiting.
    expect(await (await decide(approval)).json()).toMatchObject({ approved: [], waiting: [{ story: 'ornek', turn: 1 }, {}] });
    expect(service.decisions).toEqual([{ ...approval, note: '' }]);
    expect((await decide({ ...approval, turn: 1, question: 'sell' })).status).toBe(400);
    expect(service.decisions).toHaveLength(1);
    expect(await (await decide({ ...approval, turn: 1, question: 'publish' })).json()).toMatchObject({ approved: [{ story: 'ornek', turn: 2 }] });
    expect(service.decisions[1]).toEqual({ ...approval, turn: 1, note: '', question: 'publish' });
  });

  it.each([
    ["Vega's brain and agents, by the loopback credential", 'local', { ...AS_PHONE, ...internalAuthHeaders() }],
    ['a caller on this machine without a token', 'local', {}],
    ['a browser session', 'local', { Cookie: 'oc_ui_session=valid' }],
    ['an unknown token', 'local', { Authorization: 'Bearer nobody' }],
    ['the desktop app', 'local', { Authorization: 'Bearer desktop' }],
    ["another machine's server", 'local', { Authorization: 'Bearer server' }],
    ['a client that signed in with the password', 'local', { Authorization: 'Bearer browser' }],
    ['a tunnel link', 'tunnel', AS_PHONE],
    ['an unknown public address', 'unknown-public', AS_PHONE],
  ])('refuses %s', async (_who, scope, headers) => {
    const { get, decide } = await start({ scope });
    const answers = await Promise.all([get('', headers), get(`/ornek/${SHA}`, headers), get(`/ornek/${SHA}?oc_url_token=ok`, headers), decide(approval, headers)]);
    expect(answers.map(({ status }) => status)).toEqual([403, 403, 403, 403]);
    expect(service.seen).toEqual([]);
  });

  it('sends the service nothing of the client but the checked range', async () => {
    const { get } = await start();
    const headers = { ...AS_PHONE, Range: 'bytes=2-4', Cookie: 'a=b', 'X-Forwarded-For': '1.2.3.4', 'Tailscale-User-Login': 'someone', Via: 'proxy' };
    expect((await get(`/ornek/${SHA}`, headers)).status).toBe(206);
    expect(service.seen[0].headers).toEqual({ authorization: 'Bearer first-key', range: 'bytes=2-4', host: expect.any(String), connection: 'close' });
  });

  it('streams the video whole, in part and from the end', async () => {
    const { get } = await start();
    const read = async (range) => {
      const response = await get(`/ornek/${SHA}`, { ...AS_PHONE, ...(range && { Range: range }) });
      return [response.status, response.headers.get('content-range'), await response.text()];
    };
    expect(await read()).toEqual([200, null, '0123456789']);
    expect(await read('bytes=2-4')).toEqual([206, 'bytes 2-4/10', '234']);
    expect(await read('bytes=-3')).toEqual([206, 'bytes 7-9/10', '789']);
    expect(await read('bytes=50-')).toEqual([416, 'bytes */10', '']);
    expect(await read('lines=1-2')).toEqual([200, null, '0123456789']);
    const head = await get(`/ornek/${SHA}`, AS_PHONE, 'HEAD');
    expect([head.status, head.headers.get('content-length'), head.headers.get('content-type')]).toEqual([200, '10', 'video/mp4']);
    expect(head.headers.get('x-service')).toBeNull();
    expect(head.headers.get('cache-control')).toBe('private, no-store');
  });

  it('stops reading from the service when the phone leaves', async () => {
    await service.stop();
    service = await startFakeReviewService({ key: 'first-key', cards: [reviewCard()], video: Buffer.alloc(64 * 1024 * 1024) });
    stops[0] = service.stop;
    const { url } = await start();
    await new Promise((resolve, reject) => {
      const request = http.get(`${url}/ornek/${SHA}`, { headers: AS_PHONE }, (response) => {
        response.once('data', () => {
          request.destroy();
          resolve();
        });
      });
      request.on('error', reject);
    });
    await vi.waitFor(() => expect(service.open).toBe(0), 5000);
    expect(service.sent).toBeLessThan(32 * 1024 * 1024);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it.each([['Ornek', SHA], ['..%2Fornek', SHA], ['ornek', 'A'.repeat(64)], ['ornek', 'abc']])('does not ask the service for %s/%s', async (story, sha) => {
    const { get } = await start();
    const response = await get(`/${story}/${sha}`);
    expect([response.status, (await response.json()).code]).toEqual([404, 'gone']);
    expect(service.seen).toEqual([]);
  });

  it('tells a replaced video and a changed card from a refused note', async () => {
    const { get, decide } = await start();
    const answer = async (response) => [response.status, await response.json()];
    expect(await answer(await get(`/ornek/${'b'.repeat(64)}`))).toMatchObject([404, { code: 'gone' }]);
    expect(await answer(await decide({ ...approval, turn: 4 }))).toEqual([409, { error: 'Bu video değişti.', code: 'changed' }]);
    expect(await answer(await decide({ ...approval, decision: 'fix' }))).toEqual([400, { error: 'Düzeltme notu gerekli.', code: 'refused' }]);
    expect(await answer(await decide({ ...approval, decision: 'publish' }))).toMatchObject([400, { code: 'refused' }]);
    expect(await answer(await decide({ ...approval, turn: '0' }))).toMatchObject([400, { code: 'refused' }]);
    expect(service.decisions).toEqual([]);
  });

  it('tells where the owner decided, whatever the request claims', async () => {
    const decided = [];
    const { decide } = await start({ reviews: { decide: async (...args) => { decided.push(args); return {}; } } });
    await decide({ ...approval, device: { name: 'x' } });
    expect(decided).toEqual([[{ ...approval, device: { name: 'x' } }, { name: 'Telefon', app: 'mobile', os: 'ios' }]]);
    await decide(approval, { Authorization: 'Bearer desktop' });
    expect(decided).toHaveLength(1);
  });

  it('reads the key for every request, and is off without the file', async () => {
    const { get } = await start();
    service.key = 'second-key';
    // Not 401: the phone would take that for its own sign-in.
    const refused = await get();
    expect([refused.status, (await refused.json()).code]).toEqual([502, 'unavailable']);
    fs.writeFileSync(keyFile, 'second-key');
    expect((await get()).status).toBe(200);
    fs.rmSync(keyFile);
    const off = await get();
    expect([off.status, (await off.json()).code]).toEqual([404, 'off']);
  });

  it('tells a service that is away or answers nonsense, without the key', async () => {
    const { get } = await start();
    service.answer = [200, { waiting: 'none' }];
    expect(await (await get()).json()).toMatchObject({ code: 'unavailable' });
    await service.stop();
    stops.shift();
    const away = await get();
    const text = await away.text();
    expect([away.status, JSON.parse(text).code]).toEqual([502, 'unreachable']);
    expect(text).not.toContain('first-key');
  });

  it('answers 503 while Vega is off', async () => {
    const { get } = await start({ reviews: null });
    expect((await get()).status).toBe(503);
  });
});
