import { describe, expect, it, vi } from 'vitest';

import { KEY_REJECTED_PATTERN, describeFailure, failedTurn, parseReset, sendAndWait } from './errors.js';

describe('describeFailure', () => {
  it('reads the live quota messages with their reset time', () => {
    expect(describeFailure("You've hit your 5-hour limit · resets 12am (Europe/Istanbul)")).toEqual({
      kind: 'quota',
      resetsAt: '00:00',
      line: "Claude'un 5 saatlik kotası doldu; 00:00 itibarıyla yenileniyor.",
    });
    expect(describeFailure("You've hit your 5-hour limit · resets 2:40am (Europe/Istanbul)").resetsAt).toBe('02:40');
    expect(describeFailure("You've hit your 5-hour limit · resets 3:20pm (Europe/Istanbul)").resetsAt).toBe('15:20');
    expect(describeFailure("You've hit your weekly limit · resets Dec 19 at 12pm (Europe/Istanbul) · out of usage credits").line).toBe(
      "Claude'un haftalık kotası doldu; 19 Aralık 12:00 itibarıyla yenileniyor.",
    );
    expect(describeFailure('429 Too Many Requests').line).toBe("Claude'un 5 saatlik kotası doldu; ne zaman yenileneceğini söylemedi.");
  });

  it('tells sign-in, unreachable host, timeout, a stopped engine and a refused permission apart', () => {
    expect(describeFailure('Invalid API key · Please run /login').kind).toBe('auth');
    expect(describeFailure('fetch failed', { hostLabel: 'MSI' }).line).toBe('MSI makinesine ulaşamıyorum; kapalı olabilir ya da ağ yok.');
    expect(describeFailure('connect ECONNREFUSED 127.0.0.1:3000').kind).toBe('unreachable');
    expect(describeFailure('manager timeout').kind).toBe('timeout');
    expect(describeFailure('Claude Code stopped before the turn finished.').kind).toBe('stopped');
    expect(describeFailure('Antigravity needed the "command" permission, which headless agy cannot ask for').kind).toBe('permission');
    expect(describeFailure('Something odd\nsecond line')).toEqual({ kind: 'failed', resetsAt: null, line: 'Oturum hata verdi: Something odd.' });
  });

  it('parses no reset from a message without one', () => {
    expect(parseReset('limit reached')).toBeNull();
  });
});

describe('describeFailure hides secrets', () => {
  const SECRETS = [
    ['https://admin:SuperSecret99@api.internal/v1/chat refused', 'SuperSecret99'],
    ['bad key AIzaSyD1234567890abcdef1234567890abcd', 'AIzaSyD1234567890abcdef1234567890abcd'],
    ['upstream said Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig123', 'eyJhbGciOiJIUzI1NiJ9'],
    ['key sk-ant-api03-1234567890abcdefghijklmnop123456 rejected', 'sk-ant-api03'],
    ['config db_password=hunter2_prod_secret wrong', 'hunter2_prod_secret'],
  ];

  it.each(SECRETS)('masks %s in the sentence it says', (message, secret) => {
    const { line } = describeFailure(message);
    expect(line).not.toContain(secret);
    expect(line).toContain('***');
  });

  it('masks a secret before clipping, so a long message never leaves half of one', () => {
    const { line } = describeFailure(`${'x'.repeat(60)} token=abcdefghijklmnopqrstuvwxyz0123456789`);
    expect(line).not.toMatch(/abcdefgh/);
  });
});

describe('failedTurn and sendAndWait', () => {
  const hostsWith = (records, text = 'önceki cevap') => ({
    execute: vi.fn(async () => ({ lastAssistantMessage: { text } })),
    getJson: vi.fn(async () => ({ data: records })),
  });

  it('throws the failed turn\'s error rather than handing back the previous answer', async () => {
    const hosts = hostsWith([{ type: 'idle', outcome: 'failed', error: { type: 'api_error', message: 'limit · resets 12am' } }, { type: 'assistant', finish: 'error' }]);
    await expect(sendAndWait(hosts, 'local', { sessionId: 's 1', prompt: 'p', timeoutSec: 5 })).rejects.toThrow('limit · resets 12am');
    expect(hosts.getJson).toHaveBeenCalledWith('local', '/api/session/s%201/message?limit=3');
    expect(hosts.execute).toHaveBeenCalledWith('local', 'session.send', { sessionId: 's 1', prompt: 'p', wait: true, lastAssistant: true, timeout: 5 });
  });

  it('returns the answer of a turn that succeeded, or one whose outcome cannot be read', async () => {
    expect(await sendAndWait(hostsWith([{ type: 'idle', outcome: 'succeeded' }], 'yeni'), 'local', { sessionId: 's', prompt: 'p' })).toBe('yeni');
    const unreadable = { execute: vi.fn(async () => ({ lastAssistantMessage: { text: 'yeni' } })), getJson: vi.fn(async () => Promise.reject(new Error('404'))) };
    expect(await sendAndWait(unreadable, 'local', { sessionId: 's', prompt: 'p' })).toBe('yeni');
    expect(await failedTurn(hostsWith([{ type: 'idle', outcome: 'failed', error: {} }]), 'local', 's')).toBe('oturum hatayla bitti');
  });
});

describe('KEY_REJECTED_PATTERN', () => {
  it('knows how AI Studio and Vertex refuse a key, and not other closes', () => {
    for (const refused of [
      'Gemini Live closed (1007): API key not valid. Please pass a valid API key.',
      'Gemini Live closed (1008): API keys are not supported by this API. Expected OAuth2 access token or other authentication credentials',
      'HTTP 401 Unauthorized',
      'PERMISSION_DENIED (403)',
    ]) expect(KEY_REJECTED_PATTERN.test(refused)).toBe(true);
    for (const other of ['connection timed out', 'Gemini Live closed (1008): Publisher model was not found', 'RESOURCE_EXHAUSTED (429)']) {
      expect(KEY_REJECTED_PATTERN.test(other)).toBe(false);
    }
  });
});
