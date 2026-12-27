import { describe, expect, it } from 'vitest';

import { createTurnTranslator } from '../engine/turn-translator.js';
import { stepText } from './activity.js';
import { maskSecrets } from './secret-mask.js';
import { createLiveTurn, createOpenRuns, livePatch } from './session-live.js';
import { readTranscript } from './session-transcript.js';

const words = { text: maskSecrets, prompt: maskSecrets, files: () => [], step: (name, input) => stepText(name, input, []) };
const PROMPT = { id: 'msg_u', type: 'user', time: { created: 1 }, text: 'Başla' };

/** What a phone does with a patch. */
const applyPatch = (shown, patch) => {
  const parts = shown?.id === patch.messageId ? structuredClone(shown.parts.slice(0, patch.keep)) : [];
  if (patch.append) parts.at(-1).text += patch.append;
  if (patch.steps) {
    const { keep, steps, ...sums } = patch.steps;
    Object.assign(parts.at(-1), sums, { steps: [...parts.at(-1).steps.slice(0, keep), ...steps] });
  }
  return { id: patch.messageId, role: 'assistant', at: patch.at, parts: [...parts, ...patch.parts] };
};

/** An engine at work on one answer: its events, and its history as another reader finds it. */
const engine = () => {
  const events = [];
  const turn = createTurnTranslator({ sessionId: 'ses_1', assistantMessageID: 'msg_a', broadcast: (event) => events.push(structuredClone(event)) });
  turn.begin();
  let stored = null;
  const wire = () => {
    const record = stored ?? turn.snapshot();
    const content = record.parts.map((part) =>
      part.type === 'tool'
        ? { type: 'tool', id: part.callID, name: part.tool, time: part.time, state: { ...part.state, status: part.state.status === 'pending' ? 'streaming' : part.state.status, content: part.state.output && [{ type: 'text', text: part.state.output }] } }
        : { type: part.type, text: part.text },
    );
    return { id: record.id, type: 'assistant', time: { created: record.createdAt, completed: record.completedAt }, content };
  };
  return {
    events,
    handle: turn.handle,
    finish: () => (stored = turn.finish({ outcome: 'succeeded' })),
    read: (rich = true) => readTranscript({ getJson: async () => ({ data: [wire(), PROMPT], cursor: {} }) }, 'msi', 'ses_1', words, 'claude', { rich }),
  };
};

const work = [
  ['text.delta', { text: 'Önce ' }],
  ['text.delta', { text: 'bakıyorum. ' }],
  ['tool.started', { id: 't1', name: 'Bash' }],
  ['tool.called', { id: 't1', name: 'Bash', input: { command: 'ls' } }],
  ['tool.started', { id: 't2', name: 'Edit' }],
  ['tool.completed', { id: 't1', output: 'a\nb' }],
  ['tool.called', { id: 't2', name: 'Edit', input: { file_path: '/x.js', old_string: 'a', new_string: 'b' } }],
  ['tool.completed', { id: 't2', output: 'ok' }],
  ['reasoning.delta', { text: 'gizli düşünce' }],
  ['text.delta', { text: 'Bitti, ' }],
  ['text.delta', { text: 'hepsi tamam.' }],
];

describe('an answer while it is written', () => {
  it('ends the same as the history wherever the reading falls, with no word twice or missing', async () => {
    for (let opened = 0; opened <= work.length; opened += 1) {
      for (let late = opened; late <= work.length; late += 1) {
        const session = engine();
        const runs = createOpenRuns();
        const told = (from) => session.events.slice(from).forEach((event) => runs.onEvent('msi', 'ses_1', event));
        let live;
        let reading;
        let shown = null;
        let seen = 0;
        let isLost = false;
        const look = () => {
          const answer = live?.answer();
          const patch = answer && livePatch(shown, answer);
          if (!patch) return;
          shown = applyPatch(shown, patch);
          expect(shown).toEqual(answer);
        };
        for (let index = 0; index <= work.length; index += 1) {
          if (index === opened) {
            live = createLiveTurn(words, runs.of('msi', 'ses_1'));
            live.beginRead();
            reading = await session.read();
          }
          if (index === late) {
            // The reading began at `opened` and only arrives now, behind the events told since.
            live.read(reading.turn, true);
            look();
          }
          if (index === work.length) break;
          session.handle(...work[index]);
          told(seen);
          if (live && session.events.slice(seen).map(live.onEvent).includes('unknown')) isLost = true;
          seen = session.events.length;
          if (isLost && index >= late) {
            live.read((await session.read()).turn, true);
            isLost = false;
          }
          if (index >= late) look();
        }
        session.finish();
        if (session.events.slice(seen).map(live.onEvent).includes('unknown') || isLost) live.read((await session.read()).turn, true);
        look();
        const { messages } = await session.read();
        expect(shown.parts, `${opened}/${late}`).toEqual(messages.at(-1).parts);
      }
    }
  });

  it('never shows any part of a key, however its pieces are cut', async () => {
    const secrets = [`sk-${'a1B2'.repeat(8)}`, `ghp_${'c3D4'.repeat(8)}`, 'postgres://ali:gizliparola@host/db', 'password=gizliparola', 'Authorization: Bearer gizliparola', '--token gizliparola', '"api_key": "gizliparola"', `AIza${'SyGizliParola'.repeat(3)}`, `eyJ${'gizli'.repeat(3)}.${'parola'.repeat(3)}.${'gizli'.repeat(3)}`, `AKIA${'GIZLIPAROLAGIZLI'}`];
    for (const secret of secrets) {
      const text = `Anahtar ${secret} budur. `;
      for (let first = 1; first < text.length; first += 1) {
        const session = engine();
        const live = createLiveTurn(words);
        live.read((await session.read()).turn, true);
        const seen = [];
        let told = 0;
        for (const piece of [text.slice(0, first), text.slice(first, first + 3), text.slice(first + 3)]) {
          session.handle('text.delta', { text: piece });
          session.events.slice(told).forEach(live.onEvent);
          told = session.events.length;
          seen.push(live.answer(), (await session.read()).messages.at(-1), (await session.read(false)).messages.at(-1));
        }
        const all = JSON.stringify(seen);
        const inner = secret.match(/a1B2.*|c3D4.*|SyGizli.*|GIZLI.*|gizligizli.*|gizliparola/)[0].replace(/@.*|"$/, '');
        for (let size = 3; size <= inner.length; size += 1) expect(all, `${secret} at ${first}`).not.toContain(inner.slice(0, size));
        expect(all).toContain('***');
        expect(live.answer().parts[0].text).toMatch(/\*\*\*.* budur\.\s*$/);
      }
    }
  });

  it('asks for a new reading when pieces were missed, and does not join what does not fit', async () => {
    const session = engine();
    const live = createLiveTurn(words);
    live.read((await session.read()).turn, true);
    session.handle('text.delta', { text: 'bir iki ' });
    session.events.forEach(live.onEvent);
    live.forget();
    session.handle('text.delta', { text: 'üç ' });
    const from = session.events.length;
    session.handle('text.delta', { text: 'dört ' });
    expect(live.onEvent(session.events[from])).toBe('unknown');
    live.read((await session.read()).turn, true);
    expect(live.answer().parts).toEqual([{ type: 'text', text: 'bir iki üç dört ' }]);
  });

  it('is not put under the previous prompt while the new one is unread', async () => {
    const live = createLiveTurn(words);
    const old = engine();
    old.handle('text.delta', { text: 'Eski.' });
    old.finish();
    live.read((await old.read()).turn, true);
    live.fallBehind();
    const at = { created: 9, data: { assistantMessageID: 'msg_b', ordinal: 0 } };
    live.onEvent({ ...at, type: 'session.step.started' });
    live.onEvent({ ...at, type: 'session.text.started' });
    live.onEvent({ created: 9, type: 'session.text.delta', data: { ...at.data, delta: 'Yeni söz ' } });
    expect(live.answer()).toMatchObject({ id: 'msg_a', parts: [{ text: 'Eski.' }] });
    live.beginRead();
    live.read([{ id: 'msg_u2', type: 'user', message: { id: 'msg_u2', role: 'user', text: 'Yeni' } }], true);
    expect(live.answer()).toMatchObject({ id: 'msg_b', parts: [{ text: 'Yeni söz ' }] });
  });
});
