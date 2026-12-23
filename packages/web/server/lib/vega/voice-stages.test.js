import { describe, expect, it, vi } from 'vitest';

import { VoiceServiceError, withoutKey } from './voice-service.js';
import { createVoiceStages } from './voice-stages.js';

const drop = new VoiceServiceError('ElevenLabs', 'closed 1006');
const quota = new VoiceServiceError('ElevenLabs', 'HTTP 401 {"status":"quota_exceeded"}');

const setup = (changes = {}) => {
  const env = { clock: 0, key: 'a', onChange: vi.fn() };
  env.stages = createVoiceStages({
    title: 'Duyma',
    stages: () => [
      { id: 'eleven', label: 'ElevenLabs', setup: () => env.key },
      { id: 'google', label: 'Google', ...changes.google },
      { id: 'local', label: 'yerel tanıma', ...changes.local },
    ],
    onChange: env.onChange,
    now: () => env.clock,
  });
  return env;
};

describe('createVoiceStages', () => {
  it('starts at the first stage without a note', () => {
    const { stages } = setup();
    expect(stages.pick().id).toBe('eleven');
    expect(stages.status()).toEqual({ stage: 'eleven', note: null });
  });

  it('leaves a dropped stage alone for 15 s, then longer each time, and returns once it works', () => {
    const env = setup();
    env.stages.failed('eleven', drop);
    expect(env.stages.pick().id).toBe('google');
    expect(env.stages.status()).toEqual({ stage: 'google', note: 'Duyma: Google (ElevenLabs cevap vermiyor)' });
    env.clock = 15_000;
    expect(env.stages.pick().id).toBe('eleven');
    env.stages.failed('eleven', drop);
    env.clock = 40_000;
    expect(env.stages.pick().id).toBe('google');
    env.clock = 45_000;
    env.stages.worked('eleven');
    expect(env.stages.status()).toEqual({ stage: 'eleven', note: null });
    expect(env.onChange).toHaveBeenCalledTimes(2);
  });

  it('asks a stage with an account problem again only after ten minutes, or once its key changes', () => {
    const env = setup();
    env.stages.failed('eleven', quota);
    env.clock = 9 * 60_000;
    expect(env.stages.pick().id).toBe('google');
    expect(env.stages.status().note).toBe('Duyma: Google (ElevenLabs kotası bitti)');
    env.key = 'b';
    expect(env.stages.pick().id).toBe('eleven');
    expect(env.stages.status().note).toBeNull();
    env.key = 'a';
    env.clock = 10 * 60_000;
    expect(env.stages.pick().id).toBe('eleven');
  });

  it('goes down to the third stage and names both reasons', () => {
    const { stages } = setup({ google: { missing: () => 'Google anahtarı yok' } });
    stages.failed('eleven', quota);
    expect(stages.pick().id).toBe('local');
    expect(stages.status().note).toBe('Duyma: yerel tanıma (ElevenLabs kotası bitti, Google anahtarı yok)');
  });

  it('asks a resting stage again rather than losing the sentence, but not one with an account problem', () => {
    const { stages } = setup({ google: { missing: () => 'yok' }, local: { missing: () => 'yok' } });
    stages.failed('eleven', drop);
    expect(stages.pick().id).toBe('eleven');
    stages.failed('eleven', quota);
    expect(stages.pick()).toBeNull();
  });
});

describe('VoiceServiceError', () => {
  it.each([
    ['closed 1008 paid_plan_required', true, 'ElevenLabs bu ses için ücretli plan istiyor'],
    ['HTTP 402 {}', true, 'ElevenLabs bu ses için ücretli plan istiyor'],
    ['HTTP 401 {"detail":{"status":"quota_exceeded"}}', true, 'ElevenLabs kotası bitti'],
    ['HTTP 401 {"detail":{"status":"invalid_api_key"}}', true, 'ElevenLabs anahtarı kabul edilmedi'],
    ['HTTP 429 {}', true, 'ElevenLabs kotası bitti'],
    ['HTTP 429 {"detail":{"status":"too_many_concurrent_requests"}}', false, 'ElevenLabs cevap vermiyor'],
    ['closed 1006 ', false, 'ElevenLabs cevap vermiyor'],
    ['no final words in time', false, 'ElevenLabs cevap vermiyor'],
  ])('%s', (detail, account, reason) => {
    expect(new VoiceServiceError('ElevenLabs', detail)).toMatchObject({ account, reason });
  });

  it('takes the key out of what a service says', () => {
    expect(withoutKey('GET /?key=a%2Fb a/b', 'a/b')).toBe('GET /?key=*** ***');
  });
});
