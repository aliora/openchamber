import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fsPromises from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createLimitResetClaims } from '../../limit-reset-claims.js';
import { claimLimitReset } from './limit-reset.js';

const credentials = new Map();
const findCredential = async ({ configDir }) => credentials.get(configDir) ?? null;

const WORK = { accountId: 'work', configDir: '/work' };
const HOME = { accountId: 'home', configDir: '/home' };
const WORK_ORG = '11111111-1111-4111-8111-111111111111';
const HOME_ORG = '22222222-2222-4222-8222-222222222222';
const GRANT = { id: 'reset-1', type: 'full', resets_left: 1, usable_now: true, ends_at: '2099-01-01T00:00:00Z' };

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

let root;
let grant;
let posts;
let reads;
let profile;
let answerPost;

const organizationOf = (init) => (init.headers.Authorization === 'Bearer token-work' ? WORK_ORG : HOME_ORG);

beforeEach(async () => {
  root = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'limit-reset-claims-'));
  const expiresAt = Date.now() + 3_600_000;
  credentials.clear();
  credentials.set('/work', { accessToken: 'token-work', expiresAt });
  credentials.set('/home', { accessToken: 'token-home', expiresAt });
  grant = { ...GRANT };
  posts = [];
  reads = [];
  profile = (init) => json({ organization: { uuid: organizationOf(init) } });
  answerPost = async () => json({ result: 'reset' });
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    if (init.method === 'POST') {
      posts.push({ url, init, body: JSON.parse(init.body) });
      return answerPost();
    }
    reads.push(url);
    if (url.endsWith('/profile')) return profile(init);
    return json({ cedar_ember: { eligible: true, next_grant_id: grant.id, grants: [grant] } });
  }));
});
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await fsPromises.rm(root, { recursive: true, force: true });
});

const filePath = () => path.join(root, 'claims.json');
const openClaims = () => createLimitResetClaims({ fsPromises, filePath: filePath() });
const spend = (scope = WORK, claims = openClaims()) => claimLimitReset(scope, { grantId: 'reset-1', claims, findCredential });
const recorded = async () => JSON.parse(await fsPromises.readFile(filePath(), 'utf8')).claims;

describe('claimLimitReset', () => {
  it('reads the grant again, then sends one request to the organization of the same token', async () => {
    expect(await spend()).toEqual({ outcome: 'reset' });

    expect(reads).toHaveLength(2);
    expect(posts).toHaveLength(1);
    expect(posts[0].url).toBe(`https://api.anthropic.com/api/organizations/${WORK_ORG}/reset_rate_limits`);
    expect(posts[0].init.headers.Authorization).toBe('Bearer token-work');
    expect(posts[0].body).toEqual({ program: 'cedar_ember', grant_id: 'reset-1', request_id: expect.stringMatching(/^[0-9a-f-]{36}$/) });
    expect(await recorded()).toEqual([]);
  });

  it('does not pose as another client', async () => {
    await spend();
    for (const [, init] of fetch.mock.calls) {
      const names = Object.keys(init.headers).map((name) => name.toLowerCase());
      expect(names).not.toContain('user-agent');
      expect(names).not.toContain('x-app');
    }
  });

  it('sends one request for simultaneous confirmations', async () => {
    const claims = openClaims();
    expect(await Promise.all([spend(WORK, claims), spend(WORK, claims)])).toEqual([{ outcome: 'reset' }, { outcome: 'reset' }]);
    expect(posts).toHaveLength(1);
  });

  it('records the request before it leaves, without a token or the organization', async () => {
    let atSend;
    answerPost = async () => { atSend = await fsPromises.readFile(filePath(), 'utf8'); return json({ result: 'reset' }); };
    await spend();
    expect(JSON.parse(atSend).claims[0]).toMatchObject({ accountId: 'work', grantId: 'reset-1', requestId: posts[0].body.request_id });
    expect(atSend).not.toContain('token-work');
    expect(atSend).not.toContain(WORK_ORG);
  });

  it('sends nothing when the record cannot be written', async () => {
    const claims = createLimitResetClaims({ fsPromises, filePath: path.join(root, 'missing', 'claims.json') });
    await expect(spend(WORK, claims)).rejects.toThrow();
    expect(posts).toEqual([]);
  });

  it('never sends again after an unclear answer, also after a restart', async () => {
    const unclear = [
      async () => { throw new DOMException('timed out', 'TimeoutError'); },
      async () => json({}, 500),
      async () => new Response('<html>'),
      async () => json({ result: 'something new' }),
      async () => json({ result: 'unavailable' }),
      async () => json(null),
      async () => new Response(null, { status: 307, headers: { location: 'https://example.com' } }),
    ];
    for (const answer of unclear) {
      await fsPromises.rm(filePath(), { force: true });
      posts = [];
      answerPost = answer;
      expect(await spend()).toEqual({ outcome: 'unconfirmed' });
      answerPost = async () => json({ result: 'reset' });
      expect(await spend()).toEqual({ outcome: 'unconfirmed' });
      expect(posts).toHaveLength(1);
      expect(posts[0].init.redirect).toBe('manual');
    }
    expect((await openClaims().withClaimStatus('work', { grantId: 'reset-1', resetsLeft: 1, status: 'ready' })).status).toBe('unconfirmed');
  });

  it('allows the next reset once the count shows that the unclear one was spent', async () => {
    grant.resets_left = 2;
    answerPost = async () => json({}, 502);
    await spend();
    grant.resets_left = 1;
    answerPost = async () => json({ result: 'reset' });
    expect(await spend()).toEqual({ outcome: 'reset' });
    expect(posts).toHaveLength(2);
  });

  it('reports a documented refusal and leaves the reset usable', async () => {
    const refusals = [
      [json({ result: 'already_used' }), 'already_used'],
      [json({ result: 'not_limited' }), 'not_limited'],
      [json({ result: 'cooldown' }), 'cooldown'],
      [json({ result: 'ineligible' }), 'ineligible'],
      [json({ result: 'unavailable', reason: 'not_next_grant' }), 'not_next_grant'],
      [json({}, 403), 'rejected'],
    ];
    for (const [response, reason] of refusals) {
      answerPost = async () => response;
      expect(await spend()).toEqual({ outcome: 'refused', reason });
      expect(await recorded()).toEqual([]);
    }
  });

  it('sends nothing when the fresh read does not confirm the reset', async () => {
    grant.id = 'reset-2';
    expect(await spend()).toEqual({ outcome: 'refused', reason: 'changed' });
    grant = { ...GRANT, use_requires_limit: true };
    expect(await spend()).toEqual({ outcome: 'refused', reason: 'not_limited' });
    grant = { ...GRANT };
    for (const answer of [() => json({}, 500), () => json({}), () => json({ organization: { uuid: '../x' } })]) {
      profile = answer;
      expect(await spend()).toEqual({ outcome: 'refused', reason: 'unreadable' });
    }
    credentials.clear();
    expect(await spend()).toEqual({ outcome: 'refused', reason: 'signed_out' });
    expect(posts).toEqual([]);
  });

  it('keeps two accounts apart but not two profiles of one account', async () => {
    answerPost = async () => json({}, 500);
    await spend(WORK);
    answerPost = async () => json({ result: 'reset' });
    expect(await spend(HOME)).toEqual({ outcome: 'reset' });
    expect(posts.map(({ url }) => url.includes(WORK_ORG))).toEqual([true, false]);

    credentials.set('/home', credentials.get('/work'));
    expect(await spend(HOME)).toEqual({ outcome: 'unconfirmed' });
    expect(posts).toHaveLength(2);
  });

  it('treats an unreadable record as an unclear request', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await fsPromises.writeFile(filePath(), '{broken');
    await expect(spend()).rejects.toThrow();
    expect(posts).toEqual([]);
    expect((await openClaims().withClaimStatus('work', { grantId: 'reset-1', resetsLeft: 1, status: 'ready' })).status).toBe('unconfirmed');
  });
});
