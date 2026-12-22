import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { clearGeminiKey, describeVoiceKeys, readVoiceKey, updateVoiceKeys, writeGeminiKey } from './voice-keys.js';

describe('voice keys store', () => {
  let dataDir;
  let previousDataDir;

  beforeEach(() => {
    previousDataDir = process.env.OPENCHAMBER_DATA_DIR;
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-voice-keys-'));
    process.env.OPENCHAMBER_DATA_DIR = dataDir;
  });

  afterEach(() => {
    if (previousDataDir === undefined) delete process.env.OPENCHAMBER_DATA_DIR;
    else process.env.OPENCHAMBER_DATA_DIR = previousDataDir;
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('keeps keys in an owner-only file and answers only whether each is set', () => {
    expect(updateVoiceKeys({ openai: ' sk-openai ', stt: 'sk-stt' })).toEqual({
      state: { openai: true, openaiCompatible: false, stt: true, elevenlabs: false, gemini: false },
      changes: [{ kind: 'openai', action: 'set' }, { kind: 'stt', action: 'set' }],
    });
    expect(readVoiceKey('openai')).toBe('sk-openai');
    expect(JSON.stringify(describeVoiceKeys())).not.toContain('sk-');
    if (process.platform !== 'win32') {
      expect(fs.statSync(path.join(dataDir, 'voice-keys.json')).mode & 0o777).toBe(0o600);
    }
  });

  it('removes a key only when clear names it, and leaves the others alone', () => {
    updateVoiceKeys({ openai: 'sk-openai', openaiCompatible: 'sk-compat' });
    expect(updateVoiceKeys({ clear: ['openai'] })).toEqual({
      state: { openai: false, openaiCompatible: true, stt: false, elevenlabs: false, gemini: false },
      changes: [{ kind: 'openai', action: 'clear' }],
    });
    expect(readVoiceKey('openaiCompatible')).toBe('sk-compat');
  });

  it('refuses an empty value instead of silently removing the stored key', () => {
    updateVoiceKeys({ openai: 'sk-openai' });
    for (const empty of [null, '', '   ']) expect(() => updateVoiceKeys({ openai: empty })).toThrow();
    expect(() => updateVoiceKeys({ openai: 'sk-new', clear: ['openai'] })).toThrow();
    expect(() => updateVoiceKeys({ clear: ['gemini'] })).toThrow();
    expect(readVoiceKey('openai')).toBe('sk-openai');
  });

  it('stores the ElevenLabs key beside the others and answers only that it is set', () => {
    expect(updateVoiceKeys({ elevenlabs: 'sk_eleven' }).state).toEqual({ openai: false, openaiCompatible: false, stt: false, elevenlabs: true, gemini: false });
    expect(readVoiceKey('elevenlabs')).toBe('sk_eleven');
    expect(JSON.stringify(describeVoiceKeys())).not.toContain('sk_eleven');
  });

  it('stores the Gemini key for Vega and answers only that it is set', () => {
    expect(writeGeminiKey('gm-key').gemini).toBe(true);
    expect(readVoiceKey('gemini')).toBe('gm-key');
    expect(JSON.stringify(describeVoiceKeys())).not.toContain('gm-key');
    for (const empty of [null, '', '  ']) expect(() => writeGeminiKey(empty)).toThrow();
    expect(readVoiceKey('gemini')).toBe('gm-key');
    expect(clearGeminiKey().gemini).toBe(false);
  });

  it('leaves the Gemini key to the Vega route', () => {
    writeGeminiKey('gm-key');
    expect(() => updateVoiceKeys({ gemini: 'other' })).toThrow();
    expect(readVoiceKey('gemini')).toBe('gm-key');
  });

  it('refuses a malformed patch without touching what is stored', () => {
    updateVoiceKeys({ openai: 'sk-openai' });
    expect(() => updateVoiceKeys({ openai: 42 })).toThrow();
    expect(() => updateVoiceKeys({ somethingElse: 'x' })).toThrow();
    expect(readVoiceKey('openai')).toBe('sk-openai');
  });
});
