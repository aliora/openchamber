import { describe, expect, it } from 'vitest';
import { readVegaSettings } from './settings.js';
import { DEFAULT_STT_HINTS } from './stt.js';

describe('readVegaSettings brain model', () => {
  it('defaults to Opus, keeps Sonnet, and drops an unknown model', () => {
    expect(readVegaSettings({}).brainModel).toBe('opus');
    expect(readVegaSettings({ vegaBrainModel: 'sonnet' }).brainModel).toBe('sonnet');
    expect(readVegaSettings({ vegaBrainModel: 'gpt' }).brainModel).toBe('opus');
  });
});

describe('readVegaSettings fast answer model', () => {
  it('defaults to Sonnet, keeps Haiku, and drops an unknown model', () => {
    expect(readVegaSettings({}).talkerModel).toBe('sonnet');
    expect(readVegaSettings({ vegaTalkerModel: 'haiku' }).talkerModel).toBe('haiku');
    expect(readVegaSettings({ vegaTalkerModel: 'opus' }).talkerModel).toBe('sonnet');
  });
});

describe('readVegaSettings Vertex project', () => {
  it('has no default project and keeps the one that is set', () => {
    expect(readVegaSettings({}).vertexProject).toBe('');
    expect(readVegaSettings({ vegaVertexProject: '' }).vertexProject).toBe('');
    expect(readVegaSettings({ vegaVertexProject: 'my-project' }).vertexProject).toBe('my-project');
  });
});

describe('readVegaSettings ElevenLabs voice', () => {
  it('starts with a voice every plan may use, and only takes something that looks like a voice id', () => {
    const standard = readVegaSettings({}).elevenVoice;
    expect(standard).toMatch(/^[A-Za-z0-9]{20}$/);
    expect(readVegaSettings({ vegaElevenVoice: 'abcDEF1234' }).elevenVoice).toBe('abcDEF1234');
    expect(readVegaSettings({ vegaElevenVoice: '../v1/user' }).elevenVoice).toBe(standard);
  });
});

describe('readVegaSettings speech recognition', () => {
  it('defaults to Gemini 3.5 Flash with Whisper base behind it and the built-in names', () => {
    expect(readVegaSettings({})).toMatchObject({ sttPrimary: 'gemini-3.5-flash', sttFallback: 'whisper-base', sttHints: DEFAULT_STT_HINTS });
  });

  it('keeps a valid choice and drops an unknown one', () => {
    expect(readVegaSettings({ vegaSttPrimary: 'whisper-turbo', vegaSttFallback: 'text', vegaSttHints: ['Gate'] })).toMatchObject({
      sttPrimary: 'whisper-turbo',
      sttFallback: 'text',
      sttHints: ['Gate'],
    });
    expect(readVegaSettings({ vegaSttPrimary: 'x', vegaSttFallback: 'y', vegaSttHints: 'Gate' })).toMatchObject({
      sttPrimary: 'gemini-3.5-flash',
      sttFallback: 'whisper-base',
      sttHints: DEFAULT_STT_HINTS,
    });
  });

  it('knows no extra names until the user lists some', () => {
    expect(readVegaSettings({}).knownNames).toEqual([]);
    expect(readVegaSettings({ vegaKnownNames: ['Mavi Fener'] }).knownNames).toEqual(['Mavi Fener']);
    expect(readVegaSettings({ vegaKnownNames: 'Mavi Fener' }).knownNames).toEqual([]);
  });
});

describe('readVegaSettings logos of the machines', () => {
  it('keeps what can be read and drops the rest', () => {
    expect(readVegaSettings({})).toMatchObject({ hostLogos: {}, hostLabels: {} });
    expect(readVegaSettings({ hostLogos: 'x', hostLabels: null })).toMatchObject({ hostLogos: {}, hostLabels: {} });
    expect(readVegaSettings({ hostLogos: { 'label:mac': 'icon:laptop', 'label:pi': 5 } }).hostLogos).toEqual({ 'label:mac': 'icon:laptop', 'label:pi': '' });
  });
});
