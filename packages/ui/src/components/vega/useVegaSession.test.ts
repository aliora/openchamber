import { describe, expect, test } from 'bun:test';

import type { VegaJob, VegaServerMessage } from '@/lib/vega/vega-client';

import { INITIAL_VEGA_SESSION, vegaSessionReducer, type VegaSessionState } from './useVegaSession';

const server = (state: VegaSessionState, message: VegaServerMessage) => vegaSessionReducer(state, { type: 'server', message });

const job: VegaJob = { id: 'j1', hostId: 'pi5', hostLabel: 'Pi5', sessionId: 's1', title: 'gate logs', status: 'running', startedAt: 1 };

describe('vegaSessionReducer', () => {
  test('takes the voice state, availability and reason from state messages', () => {
    const next = server(INITIAL_VEGA_SESSION, { type: 'state', state: 'listening', voiceAvailable: false, reason: 'no credits' });
    expect(next.voiceState).toBe('listening');
    expect(next.voiceAvailable).toBe(false);
    expect(next.reason).toBe('no credits');
    expect(server(next, { type: 'state', state: 'asleep', voiceAvailable: true }).reason).toBeNull();
  });

  test('keeps the last voice engine when a state message from an older server leaves it out', () => {
    expect(INITIAL_VEGA_SESSION.voiceEngine).toBe('gemini');
    const fallback = server(INITIAL_VEGA_SESSION, { type: 'state', state: 'listening', voiceAvailable: true, voiceEngine: 'fallback' });
    expect(fallback.voiceEngine).toBe('fallback');
    expect(server(fallback, { type: 'state', state: 'asleep', voiceAvailable: true }).voiceEngine).toBe('fallback');
  });

  test('follows which service hears and speaks, and forgets it with an older server', () => {
    const voiceStages = { hearing: { stage: 'google', note: 'Duyma: Google (ElevenLabs kotası bitti)' }, speech: { stage: 'elevenlabs', note: null } };
    const next = server(INITIAL_VEGA_SESSION, { type: 'state', state: 'listening', voiceAvailable: true, voiceStages });
    expect(next.voiceStages).toEqual(voiceStages);
    expect(server(next, { type: 'state', state: 'asleep', voiceAvailable: true }).voiceStages).toBeNull();
  });

  test('streams a transcript entry by id and finalizes it in place', () => {
    let state = server(INITIAL_VEGA_SESSION, { type: 'transcript', role: 'user', text: 'Vega, Pi5', final: false, id: 't1' });
    state = server(state, { type: 'transcript', role: 'user', text: "Vega, Pi5'te gate loglarına bak", final: true, id: 't1' });
    state = server(state, { type: 'transcript', role: 'narrator', text: 'Loglara bakıyorum.', final: true, id: 't2' });
    expect(state.transcript).toEqual([
      { id: 't1', role: 'user', text: "Vega, Pi5'te gate loglarına bak", final: true, spoken: true, flags: [], at: undefined, streamed: true },
      { id: 't2', role: 'narrator', text: 'Loglara bakıyorum.', final: true, spoken: false, flags: [], at: undefined, streamed: true },
    ]);
  });

  test('keeps the page of a line, live and from the history', () => {
    const page = { html: '<table></table>' };
    const live = server(INITIAL_VEGA_SESSION, { type: 'transcript', role: 'vega', text: 'Tablo', final: true, id: 'p1', page });
    expect(live.transcript[0].page).toEqual(page);
    const reloaded = server(INITIAL_VEGA_SESSION, { type: 'history', lines: [{ id: 'p1', role: 'vega', text: 'Tablo', page }] });
    expect(reloaded.transcript[0].page).toEqual(page);
  });

  test('removes a spoken line the server withdraws, and one whose end was lost with the connection', () => {
    const live = server(INITIAL_VEGA_SESSION, { type: 'transcript', role: 'user', text: 'hım', final: false, id: 't1' });
    const withdrawal: VegaServerMessage = { type: 'transcript', role: 'user', text: '', final: true, id: 't1' };
    expect(server(live, withdrawal).transcript).toEqual([]);
    expect(server(INITIAL_VEGA_SESSION, withdrawal).transcript).toEqual([]);
    expect(vegaSessionReducer(live, { type: 'connection', connection: 'connecting' }).transcript).toEqual([]);
  });

  test('keeps the source and flags of a line as it streams and finalizes', () => {
    let state = server(INITIAL_VEGA_SESSION, { type: 'transcript', role: 'vega', text: 'Gate', final: false, id: 'v1', source: 'gemini', flags: [] });
    state = server(state, { type: 'transcript', role: 'vega', text: 'Gate çalışıyor.', final: true, id: 'v1', source: 'gemini', flags: ['ungrounded'] });
    expect(state.transcript[0]).toMatchObject({ source: 'gemini', flags: ['ungrounded'] });
  });

  test('marks a user entry the broker echoes from typed text as not spoken, once', () => {
    let state = vegaSessionReducer(INITIAL_VEGA_SESSION, { type: 'typed', text: ' zone testleri? ' });
    state = server(state, { type: 'transcript', role: 'user', text: 'zone testleri?', final: true, id: 'a' });
    state = server(state, { type: 'transcript', role: 'user', text: 'zone testleri?', final: true, id: 'b' });
    expect(state.transcript.map((entry) => entry.spoken)).toEqual([false, true]);
    expect(state.typed).toEqual([]);
  });

  test('shows the saved history on connect, replacing finished lines and keeping a line still being spoken', () => {
    let state = server(INITIAL_VEGA_SESSION, { type: 'transcript', role: 'user', text: 'eski', final: true, id: 'gone' });
    state = server(state, { type: 'transcript', role: 'vega', text: 'Şu an söylü', final: false, id: 'live' });
    state = server(state, {
      type: 'history',
      lines: [
        { id: 'u1', role: 'user', text: 'Pi5 nasıl?', spoken: true },
        { id: 'v1', role: 'vega', text: 'Bakıyorum.', source: 'narrator', flags: ['drift'] },
      ],
    });
    expect(state.transcript).toEqual([
      { id: 'u1', role: 'user', text: 'Pi5 nasıl?', final: true, spoken: true, source: undefined, flags: [], at: undefined, streamed: false },
      { id: 'v1', role: 'vega', text: 'Bakıyorum.', final: true, spoken: false, source: 'narrator', flags: ['drift'], at: undefined, streamed: false },
      { id: 'live', role: 'vega', text: 'Şu an söylü', final: false, spoken: false, source: undefined, flags: [], at: undefined, streamed: true },
    ]);
  });

  test('empties the finished lines when the history is cleared', () => {
    const state = server(INITIAL_VEGA_SESSION, { type: 'transcript', role: 'user', text: 'sil', final: true, id: 'u1' });
    expect(server(state, { type: 'history', lines: [] }).transcript).toEqual([]);
  });

  test('keeps the last 200 transcript entries', () => {
    let state = INITIAL_VEGA_SESSION;
    for (let index = 0; index < 205; index += 1) {
      state = server(state, { type: 'transcript', role: 'vega', text: String(index), final: true, id: `u${index}` });
    }
    expect(state.transcript).toHaveLength(200);
    expect(state.transcript[0]?.id).toBe('u5');
  });

  test('keeps the conversation grant from state messages, with its deadline on this clock', () => {
    const before = Date.now();
    const granted = server(INITIAL_VEGA_SESSION, {
      type: 'state',
      state: 'listening',
      voiceAvailable: true,
      grantAvailable: true,
      autoApprove: true,
      conversationId: 'c1',
      autoApproveBy: { platform: 'ios', method: 'faceid' },
      autoApproveExpiresInMs: 60_000,
    });
    expect(granted).toMatchObject({ conversationId: 'c1', grantAvailable: true, autoApprove: true });
    expect(granted.autoApproveUntil).toBeGreaterThanOrEqual(before + 60_000);

    const revoked = server(granted, { type: 'state', state: 'listening', voiceAvailable: true });
    expect(revoked).toMatchObject({ conversationId: null, grantAvailable: false, autoApprove: false, autoApproveUntil: null });
  });

  test('sets the step on its own job only, and removes it on null', () => {
    const step = { kind: 'write', detail: 'backup.yaml' } as const;
    let state = server(INITIAL_VEGA_SESSION, { type: 'jobs', jobs: [job, { ...job, id: 'j2' }] });
    state = server(state, { type: 'job.step', jobId: 'j2', step });
    expect(state.jobs.map((entry) => entry.step)).toEqual([undefined, step]);
    state = server(state, { type: 'job.step', jobId: 'j2', step: null });
    expect(state.jobs[1]?.step).toBeUndefined();
  });

  test('replaces jobs and the pending item, and clears the pending item on null', () => {
    const item = { id: 'p1', jobId: 'j1', kind: 'permission' as const, title: 'bash', detail: 'git push', critical: true, irreversible: true };
    let state = server(INITIAL_VEGA_SESSION, { type: 'jobs', jobs: [{ ...job, status: 'waiting', pending: item }] });
    state = server(state, { type: 'pending', item });
    expect(state.jobs[0]?.pending).toEqual(item);
    expect(state.pending).toEqual(item);
    expect(server(state, { type: 'pending', item: null }).pending).toBeNull();
  });

  test('numbers show requests so the same request opens once', () => {
    const first = server(INITIAL_VEGA_SESSION, { type: 'show', jobId: 'j1', sessionId: 's1', hostId: 'pi5' });
    const second = server(first, { type: 'show', jobId: 'j1', sessionId: 's1', hostId: 'pi5' });
    expect(first.show?.seq).toBe(1);
    expect(second.show?.seq).toBe(2);
  });

  test('reports each failed answer to a card, also a second one for the same card', () => {
    const first = server(INITIAL_VEGA_SESSION, { type: 'error', message: 'ENOSPC', itemId: 'p1' });
    const second = server(first, { type: 'error', message: 'ENOSPC', itemId: 'p1' });
    expect(first.failedReply).toEqual({ itemId: 'p1' });
    expect(second.failedReply).not.toBe(first.failedReply);
    expect(server(first, { type: 'error', message: 'Pi5 unreachable' }).failedReply).toBe(first.failedReply);
  });

  test('keeps the last error and clears it when the connection opens again', () => {
    const failed = server(INITIAL_VEGA_SESSION, { type: 'error', message: 'Pi5 unreachable' });
    expect(failed.error).toBe('Pi5 unreachable');
    expect(vegaSessionReducer(failed, { type: 'connection', connection: 'open' }).error).toBeNull();
  });

  test('a dropped connection shows Vega asleep but keeps the conversation and jobs', () => {
    let state = server(INITIAL_VEGA_SESSION, { type: 'state', state: 'speaking', voiceAvailable: true });
    state = server(state, { type: 'jobs', jobs: [job] });
    state = vegaSessionReducer(state, { type: 'connection', connection: 'closed' });
    expect(state.voiceState).toBe('asleep');
    expect(state.jobs).toEqual([job]);
  });

  test('keeps the last four activity rows with the moment they came, and opens and closes media', () => {
    let state = INITIAL_VEGA_SESSION;
    for (const id of ['a1', 'a2', 'a3', 'a4', 'a5']) {
      state = server(state, { type: 'activity', id, jobId: 'j1', hostLabel: 'Pi5', kind: 'read', label: `Pi5 · okuma · ${id}`, at: 1 });
    }
    expect(state.activity.map((row) => row.id)).toEqual(['a2', 'a3', 'a4', 'a5']);
    expect(state.activity[0].receivedAt).toBeGreaterThan(0);

    const media = { type: 'media', id: 'm1', jobId: 'j1', kind: 'image', url: '/api/fs/raw?path=%2Fp%2Fa.png&directory=%2Fp', caption: 'a.png' } as const;
    state = server(state, media);
    expect(state.media).toEqual(media);
    expect(vegaSessionReducer(state, { type: 'media.closed' }).media).toBeNull();
  });
});
