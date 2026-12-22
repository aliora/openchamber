import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { createFallbackBrain } from './fallback-brain.js';

const SYSTEM = 'KURALLAR';

const fakeHosts = ({ missing = new Set(), reply = () => '{"say": "Buradayım.", "tool": null}', failed = '' } = {}) => {
  let created = 0;
  const sends = [];
  return {
    sends,
    createRestrictedSession: vi.fn(async () => {
      created += 1;
      return { sessionId: `brain-${created}`, permissionMode: 'manual' };
    }),
    execute: vi.fn(async (hostId, action, input) => {
      if (action === 'session.status') {
        if (missing.has(input.sessionId)) throw new Error('Session not found');
        return { status: { type: 'idle' } };
      }
      if (action === 'session.send') {
        sends.push(input);
        return { lastAssistantMessage: { text: await reply(input) } };
      }
      throw new Error(`unexpected ${action}`);
    }),
    getJson: vi.fn(async () => ({ data: [{ type: 'idle', outcome: failed ? 'failed' : 'succeeded', error: failed ? { type: 'api_error', message: failed } : undefined }] })),
  };
};

const setup = (options = {}) => {
  const stateFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vega-brain-')), 'brain.json');
  const hosts = options.hosts ?? fakeHosts();
  const brain = createFallbackBrain({ hosts, directory: '/data/vega', stateFile, ...options });
  return { hosts, brain, stateFile };
};

describe('fallback brain', () => {
  it('opens one restricted haiku session and sends the rules and recent turns only once', async () => {
    const { hosts, brain } = setup();
    const reply = await brain.think({ system: SYSTEM, text: 'durum ne', history: ['Vega: Merhaba.'] });
    await brain.think({ system: SYSTEM, text: 'teşekkürler', history: ['Vega: Merhaba.', 'Kullanıcı: durum ne'] });

    expect(reply).toBe('{"say": "Buradayım.", "tool": null}');
    expect(hosts.createRestrictedSession).toHaveBeenCalledTimes(1);
    expect(hosts.createRestrictedSession).toHaveBeenCalledWith('local', { directory: '/data/vega', title: 'Vega Beyin', model: 'anthropic/haiku', noTools: true });
    expect(hosts.sends.map((send) => send.prompt)).toEqual(['KURALLAR\n\nVega: Merhaba.\nKullanıcı: durum ne', 'Kullanıcı: teşekkürler']);
    expect(hosts.sends[0]).toMatchObject({ sessionId: 'brain-1', wait: true, lastAssistant: true });
  });

  it('warms once, and a turn asked during the warm-up waits for it instead of opening a second session', async () => {
    const { hosts, brain } = setup();
    const warming = brain.warm({ system: SYSTEM });
    const turn = brain.think({ system: SYSTEM, text: 'durum ne', history: [] });
    await Promise.all([warming, turn]);
    await brain.warm({ system: SYSTEM });

    expect(hosts.createRestrictedSession).toHaveBeenCalledTimes(1);
    expect(hosts.sends).toHaveLength(2);
    expect(hosts.sends[0].prompt).toMatch(/^KURALLAR\n\nHazırlık turu/);
    expect(hosts.sends[1].prompt).toBe('Kullanıcı: durum ne');
  });

  it('starts a new session after the turn limit and when the saved one is gone', async () => {
    const hosts = fakeHosts();
    const { brain, stateFile } = setup({ hosts, maxTurns: 2 });
    await brain.think({ system: SYSTEM, text: 'bir', history: [] });
    await brain.think({ system: SYSTEM, text: 'iki', history: [] });
    await brain.think({ system: SYSTEM, text: 'üç', history: ['Kullanıcı: iki'] });
    expect(hosts.sends.map((send) => send.sessionId)).toEqual(['brain-1', 'brain-1', 'brain-2']);
    expect(hosts.sends[2].prompt).toBe('KURALLAR\n\nKullanıcı: iki\nKullanıcı: üç');

    hosts.sends.length = 0;
    const restarted = createFallbackBrain({ hosts: { ...hosts, execute: fakeHosts({ missing: new Set(['brain-2']) }).execute }, directory: '/d', stateFile });
    await restarted.think({ system: SYSTEM, text: 'dört', history: [] });
    expect(restarted.sessionId).toBe('brain-3');
  });

  it('names its stored session before its first turn, so an account switch right after a restart reaches it', () => {
    const { stateFile } = setup();
    fs.writeFileSync(stateFile, JSON.stringify({ sessionId: 'brain-persisted', turns: 3, noTools: true }));

    expect(createFallbackBrain({ hosts: fakeHosts(), directory: '/data/vega', stateFile }).sessionId).toBe('brain-persisted');
  });

  it('keeps the session after a restart while it is under the limit', async () => {
    const { hosts, brain, stateFile } = setup();
    await brain.think({ system: SYSTEM, text: 'bir', history: [] });
    const restarted = createFallbackBrain({ hosts, directory: '/data/vega', stateFile });
    await restarted.think({ system: SYSTEM, text: 'iki', history: [] });
    expect(hosts.createRestrictedSession).toHaveBeenCalledTimes(1);
    expect(hosts.sends.at(-1)).toMatchObject({ sessionId: 'brain-1', prompt: 'Kullanıcı: iki' });
  });

  it('throws the turn\'s own error when the brain ran out of quota', async () => {
    const { brain } = setup({ hosts: fakeHosts({ failed: "You've hit your 5-hour limit · resets 12am (Europe/Istanbul)" }) });
    await expect(brain.think({ system: 's', text: 'merhaba' })).rejects.toThrow('5-hour limit');
  });

  it('rejects a turn that outlives the timeout and still answers the next one', async () => {
    let calls = 0;
    const hosts = fakeHosts({ reply: () => (calls++ === 0 ? new Promise(() => {}) : '{"say": "Tamam.", "tool": null}') });
    const { brain } = setup({ hosts, timeoutMs: 20 });
    await expect(brain.think({ system: SYSTEM, text: 'bir', history: [] })).rejects.toThrow('brain timeout');
    await expect(brain.think({ system: SYSTEM, text: 'iki', history: [] })).resolves.toBe('{"say": "Tamam.", "tool": null}');
  });
  it('asks once more when a turn fails on a usage limit, since the engine moves the session to the next account', async () => {
    let failed = "You've hit your limit · resets 4:30pm (Europe/Istanbul)";
    const hosts = fakeHosts();
    hosts.getJson.mockImplementation(async () => {
      const message = failed;
      failed = '';
      return { data: [{ type: 'idle', outcome: message ? 'failed' : 'succeeded', error: message ? { type: 'api_error', message } : undefined }] };
    });
    const { brain } = setup({ hosts, limitRetryMs: 1 });

    expect(await brain.think({ system: SYSTEM, text: 'durum ne', history: [] })).toBe('{"say": "Buradayım.", "tool": null}');
    expect(hosts.sends).toHaveLength(2);
  });

  it('does not ask again for a failure that is not a usage limit', async () => {
    const { hosts, brain } = setup({ hosts: fakeHosts({ failed: 'socket hang up' }), limitRetryMs: 1 });
    await expect(brain.think({ system: SYSTEM, text: 'durum ne', history: [] })).rejects.toThrow('socket hang up');
    expect(hosts.sends).toHaveLength(1);
  });
});
