import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { Pcm16MonoResampler } from '../dictation/audio.js';
import { detectSayTtsCapability } from '../tts/capability-runtime.js';
import { detectTextLanguage, pickVoiceForLanguage } from '../tts/language-detect.js';

const OUTPUT_RATE = 24000;
const TURKISH_PIPER_MODEL = 'piper-tr_TR-dfki-medium';
const SAY_TIMEOUT_MS = 15000;
const DEFAULT_LANGUAGE = 'tr';
// The voice list starts with macOS novelty voices (Albert, Bad News...), so the first match of a locale can be one.
const PREFERRED_SAY_VOICES = { en: ['Samantha', 'Daniel'] };

// A short line with no telling word ("Tamam.") is Turkish, the language the fallback speaks by default.
const lineLanguage = (text) => detectTextLanguage(text, DEFAULT_LANGUAGE).language;

/** PCM16 samples and rate of a WAV file; `say` adds chunks before `data`, so they are walked, not skipped by size. */
export function readWavPcm16(wav) {
  let sampleRate = 0;
  for (let offset = 12; offset + 8 <= wav.length; ) {
    const id = wav.toString('ascii', offset, offset + 4);
    const size = wav.readUInt32LE(offset + 4);
    if (id === 'fmt ') sampleRate = wav.readUInt32LE(offset + 12);
    if (id === 'data') return { pcm: wav.subarray(offset + 8, offset + 8 + size), sampleRate };
    offset += 8 + size + (size % 2);
  }
  throw new Error('WAV has no data chunk');
}

const toOutputRate = ({ pcm, sampleRate }) =>
  sampleRate === OUTPUT_RATE ? pcm : new Pcm16MonoResampler({ inputRate: sampleRate, outputRate: OUTPUT_RATE }).processChunk(pcm);

/** macOS `say` to 24 kHz PCM16. The text goes in on stdin and the voice as its own argument, never through a shell. */
export async function synthesizeWithSay(text, { voice, spawnImpl = spawn }) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vega-say-'));
  const file = path.join(dir, 'line.wav');
  try {
    await new Promise((resolve, reject) => {
      const child = spawnImpl('say', ['-v', voice, '-o', file, '--file-format=WAVE', `--data-format=LEI16@${OUTPUT_RATE}`, '-f', '-'], {
        stdio: ['pipe', 'ignore', 'pipe'],
        timeout: SAY_TIMEOUT_MS,
      });
      let stderr = '';
      child.stderr.on('data', (data) => {
        stderr += data;
      });
      child.on('error', reject);
      child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`say exited ${code}: ${stderr.trim()}`))));
      child.stdin.end(text);
    });
    return toOutputRate(readWavPcm16(await fs.readFile(file)));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

let sayVoices = null;
const installedSayVoices = () => {
  sayVoices ??= detectSayTtsCapability({ platform: 'darwin' }).then((capability) => capability.voices);
  return sayVoices;
};

/** The `say` voice for a line: the configured voice for Turkish, an installed voice of the line's language otherwise. */
export function pickSayVoice(text, { turkishVoice, voices }) {
  const language = lineLanguage(text);
  if (language === DEFAULT_LANGUAGE) return turkishVoice;
  const preferred = PREFERRED_SAY_VOICES[language]?.find((name) => voices.some((voice) => voice.name === name));
  return preferred ?? pickVoiceForLanguage(language, voices) ?? turkishVoice;
}

/** A fallback line through `say`, in the voice of the line's language. */
export async function speakWithSay(text, { turkishVoice, listVoices = installedSayVoices, spawnImpl }) {
  return synthesizeWithSay(text, { voice: pickSayVoice(text, { turkishVoice, voices: await listVoices() }), spawnImpl });
}

/** The local Piper Turkish voice for hosts without `say`; another language gets the catalog model for it. */
export async function synthesizeWithPiper(text, dictationService) {
  const request = lineLanguage(text) === DEFAULT_LANGUAGE ? { text, model: TURKISH_PIPER_MODEL } : { text, language: 'auto' };
  const result = await dictationService.synthesizeSpeech(request);
  if (result.error) throw new Error(result.error);
  return toOutputRate(readWavPcm16(result.audio));
}
