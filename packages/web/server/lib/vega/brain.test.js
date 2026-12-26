import { describe, expect, it, vi } from 'vitest';
import { brainTitle, createBrain, isBrainTitle, VOICE_BRIEF } from './brain.js';

const fakeHosts = () => {
  const sent = [];
  return {
    sent,
    createBrainSession: vi.fn(async (_hostId, options) => ({ sessionId: `ses_${sent.length}`, directory: options.directory, permissionMode: options.permissionMode })),
    execute: vi.fn(async (_hostId, action, input) => {
      if (action === 'session.send') sent.push(input);
      return {};
    }),
  };
};

const makeBrain = (hosts, overrides = {}) =>
  createBrain({
    hosts,
    homeFor: async () => null,
    accountFor: async () => undefined,
    directory: '/tmp/vega',
    now: Date.now,
    permissionModeFor: () => ({ permissionMode: 'auto' }),
    ...overrides,
  });

describe('brain', () => {
  it('titles the session with the local hour and minute', () => {
    expect(brainTitle(new Date(2026, 11, 21, 9, 5))).toBe('Vega · 09:05');
  });

  it('opens one session per call and sends the voice brief before the first sentence only', async () => {
    const hosts = fakeHosts();
    const brain = makeBrain(hosts, {
      homeFor: async () => 'ses_home',
      accountFor: async () => 'acc1',
      now: () => new Date(2026, 11, 21, 22, 40).getTime(),
    });
    await Promise.all([brain.send('pixel loglarına bak'), brain.send('şimdi özetle')]);
    expect(hosts.createBrainSession).toHaveBeenCalledTimes(1);
    expect(hosts.createBrainSession.mock.calls[0]).toEqual([
      'local',
      { directory: '/tmp/vega', title: 'Vega · 22:40', model: 'anthropic/opus', accountId: 'acc1', parentID: 'ses_home', permissionMode: 'auto' },
    ]);
    expect(hosts.sent[0].prompt).toBe(`${VOICE_BRIEF}\n\npixel loglarına bak`);
    expect(hosts.sent[1].prompt).toBe('şimdi özetle');
    expect(VOICE_BRIEF).toMatch(/<ekran>/);
    expect(VOICE_BRIEF).toContain('anthropic/opus[200k]');
    expect(VOICE_BRIEF).toContain('en çok iki kısa cümle');
    expect(VOICE_BRIEF).toContain('Uzun işte araçlardan önce hiçbir şey yazma');
    expect(brain.isBrain('local', brain.sessionId)).toBe(true);
    expect(brain.isBrain('pi5', brain.sessionId)).toBe(false);
  });

  it('tells the brain once where to put a file it makes only to show', async () => {
    const hosts = fakeHosts();
    const brain = makeBrain(hosts, { outputDir: '/data/out' });
    await brain.send('bir');
    await brain.send('iki');
    expect(hosts.sent[0].prompt).toContain('/data/out');
    expect(hosts.sent[1].prompt).toBe('iki');
    expect(VOICE_BRIEF).toMatch(/<dosya/);
  });

  it('puts the earlier conversation before the brief of the first sentence only', async () => {
    const hosts = fakeHosts();
    const brain = makeBrain(hosts);
    await brain.send('bir', { history: 'ÖNCEKİ' });
    await brain.send('iki', { history: 'ÖNCEKİ' });
    expect(hosts.sent.map((input) => input.prompt)).toEqual([`ÖNCEKİ\n\n${VOICE_BRIEF}\n\nbir`, 'iki']);
  });

  it('uses the brain model chosen in the settings and falls back to Opus for an unknown one', async () => {
    const hosts = fakeHosts();
    await makeBrain(hosts, { brainModel: () => 'sonnet' }).send('merhaba');
    await makeBrain(hosts, { brainModel: () => 'gpt' }).send('merhaba');
    expect(hosts.createBrainSession.mock.calls.map(([, options]) => options.model)).toEqual(['anthropic/sonnet', 'anthropic/opus']);
  });

  it('sends the brief again with the next sentence when the first send fails', async () => {
    const hosts = fakeHosts();
    const execute = hosts.execute.getMockImplementation();
    hosts.execute.mockImplementationOnce(async () => Promise.reject(new Error('busy'))).mockImplementation(execute);
    const brain = makeBrain(hosts);
    await expect(brain.send('bir')).rejects.toThrow('busy');
    await brain.send('iki');
    expect(hosts.sent.map((input) => input.prompt)).toEqual([`${VOICE_BRIEF}\n\niki`]);
  });

  it('stays closed when it is closed while its session is still opening', async () => {
    const hosts = fakeHosts();
    let finishOpening;
    hosts.createBrainSession.mockImplementationOnce(() => new Promise((resolve) => (finishOpening = () => resolve({ sessionId: 'ses_late' }))));
    const brain = makeBrain(hosts);
    const sending = brain.send('merhaba');
    await vi.waitFor(() => expect(finishOpening).toBeTypeOf('function'));
    brain.close();
    finishOpening();
    await sending;
    expect(brain.isBrain('local', 'ses_late')).toBe(false);
    expect(hosts.sent).toEqual([]);
  });

  it('sends a sentence said after a close in a new session while the old one is still opening', async () => {
    const hosts = fakeHosts();
    let finishOpening;
    hosts.createBrainSession.mockImplementationOnce(() => new Promise((resolve) => (finishOpening = () => resolve({ sessionId: 'ses_late' }))));
    const brain = makeBrain(hosts);
    const before = brain.send('bir');
    await vi.waitFor(() => expect(finishOpening).toBeTypeOf('function'));
    brain.close();
    const after = brain.send('iki');
    finishOpening();
    await Promise.all([before, after]);
    expect(hosts.sent).toHaveLength(1);
    expect(hosts.sent[0]).toMatchObject({ sessionId: brain.sessionId });
    expect(hosts.sent[0].prompt).toMatch(/iki$/);
    expect(brain.sessionId).not.toBe('ses_late');
  });

  it('goes on in the saved session of a chat, with the brief again and without the history', async () => {
    const hosts = fakeHosts();
    const brain = makeBrain(hosts);
    brain.bind('a', { hostId: 'local', sessionId: 'ses_saved' });
    expect(brain.isBrain('local', 'ses_saved')).toBe(true);
    await brain.send('bir', { history: 'ÖNCEKİ' });
    await brain.send('iki');
    expect(hosts.createBrainSession).not.toHaveBeenCalled();
    expect(hosts.sent).toEqual([{ sessionId: 'ses_saved', prompt: `${VOICE_BRIEF}\n\nbir` }, { sessionId: 'ses_saved', prompt: 'iki' }]);
  });

  it('opens a new session with the history only when the saved one is gone', async () => {
    const hosts = fakeHosts();
    const execute = hosts.execute.getMockImplementation();
    hosts.execute.mockImplementationOnce(async () => Promise.reject(new Error('busy'))).mockImplementationOnce(async () => Promise.reject(new Error('Session not found'))).mockImplementation(execute);
    hosts.getJson = vi.fn(async () => ({ id: 'ses_saved' }));
    const opened = [];
    const brain = makeBrain(hosts, { onOpened: (...args) => opened.push(args) });
    brain.bind('a', { hostId: 'local', sessionId: 'ses_saved' });
    await expect(brain.send('bir', { history: 'ÖNCEKİ' })).rejects.toThrow('busy');
    expect(hosts.createBrainSession).not.toHaveBeenCalled();
    hosts.getJson.mockRejectedValue(new Error('Bu Mac: HTTP 404'));
    await brain.send('bir', { history: 'ÖNCEKİ' });
    expect(hosts.sent).toEqual([{ sessionId: 'ses_0', prompt: `ÖNCEKİ\n\n${VOICE_BRIEF}\n\nbir` }]);
    expect(opened).toEqual([['a', { hostId: 'local', sessionId: 'ses_0' }]]);
  });

  it('delivers a sentence to the chat it was said in when another chat is opened meanwhile', async () => {
    const hosts = fakeHosts();
    let finishOpening;
    hosts.createBrainSession.mockImplementationOnce(() => new Promise((resolve) => (finishOpening = () => resolve({ sessionId: 'ses_a' }))));
    const opened = [];
    const brain = makeBrain(hosts, { onOpened: (chatId, { sessionId }) => opened.push([chatId, sessionId]) });
    brain.bind('a');
    const here = brain.here();
    const sending = here.send('bir');
    await vi.waitFor(() => expect(finishOpening).toBeTypeOf('function'));
    brain.bind('b', { hostId: 'local', sessionId: 'ses_b' });
    finishOpening();
    await sending;
    await here.send('iki');
    expect(hosts.sent.map(({ sessionId }) => sessionId)).toEqual(['ses_a', 'ses_a']);
    expect(opened).toEqual([['a', 'ses_a']]);
    expect(here.sessionId).toBe('ses_a');
    expect(brain.sessionId).toBe('ses_b');
  });

  it('knows a brain session by its title', () => {
    expect(isBrainTitle(brainTitle(new Date(2026, 11, 22, 9, 5)))).toBe(true);
    expect(isBrainTitle('Vega')).toBe(false);
    expect(isBrainTitle('Vega · pixel logları')).toBe(false);
  });

  it('opens a new session after close and lets a failed open be retried', async () => {
    const hosts = fakeHosts();
    hosts.createBrainSession.mockRejectedValueOnce(new Error('host down'));
    const brain = makeBrain(hosts);
    await expect(brain.send('bir')).rejects.toThrow('host down');
    await brain.send('bir');
    brain.close();
    expect(brain.sessionId).toBeNull();
    await brain.send('iki');
    expect(hosts.createBrainSession).toHaveBeenCalledTimes(3);
    expect(hosts.sent.map((input) => input.prompt.endsWith('\n\nbir') || input.prompt.endsWith('\n\niki'))).toEqual([true, true]);
  });
});
