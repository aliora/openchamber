import { describe, expect, it } from 'vitest';

import { internalAuthHeaders } from '../ui-auth/internal-credential.js';
import { describeKeyClient, logKeyChanges } from './key-audit.js';

const fakeRequest = ({ headers = {}, address = '192.168.1.20' } = {}) => ({ headers, socket: { remoteAddress: address } });
const scoped = (scope) => ({ classifyRequestScope: () => scope });

describe('key audit', () => {
  it('names the owner, a paired device, a tunnel visitor and Vega itself', async () => {
    const devices = { resolveAuthContext: async () => ({ type: 'client', clientId: 'iphone-7' }) };
    expect(await describeKeyClient(fakeRequest(), {}, { tunnelAuthController: scoped('local') })).toBe('client=owner scope=local ip=192.168.1.20');
    expect(await describeKeyClient(fakeRequest({ headers: { authorization: 'Bearer t' } }), {}, { tunnelAuthController: scoped('local'), uiAuthController: devices }))
      .toBe('client=device:iphone-7 scope=local ip=192.168.1.20');
    expect(await describeKeyClient(fakeRequest(), {}, { tunnelAuthController: scoped('tunnel') })).toBe('client=tunnel scope=tunnel ip=192.168.1.20');
    expect(await describeKeyClient(fakeRequest({ headers: internalAuthHeaders(), address: '127.0.0.1' }), {}, {})).toBe('client=vega ip=127.0.0.1');
  });

  it('writes one line per change with the time, the action, the kind and the client', () => {
    const lines = [];
    logKeyChanges(
      [{ kind: 'gemini', action: 'set' }, { kind: 'openai', action: 'clear' }],
      'client=owner scope=local ip=127.0.0.1',
      { now: () => new Date('2026-12-21T13:30:00Z'), log: (line) => lines.push(line) },
    );
    expect(lines).toEqual([
      '[keys] 2026-12-21T13:30:00.000Z set gemini client=owner scope=local ip=127.0.0.1',
      '[keys] 2026-12-21T13:30:00.000Z clear openai client=owner scope=local ip=127.0.0.1',
    ]);
  });
});
