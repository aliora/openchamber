import { describe, expect, test } from 'bun:test';

import { parseVegaServerMessage } from './vega-client';

describe('parseVegaServerMessage', () => {
  test('parses the saved history and drops a malformed line list', () => {
    const history = { type: 'history', lines: [{ id: 'u1', role: 'user', text: 'merhaba', spoken: true }, { id: 'v1', role: 'vega', text: 'selam', source: 'gemini', flags: [] }] };
    expect(parseVegaServerMessage(JSON.stringify({ ...history, lines: history.lines.map((line) => ({ ...line, final: true })) }))).toEqual(history);
    expect(parseVegaServerMessage(JSON.stringify({ type: 'history', lines: [{ id: 'x', role: 'robot', text: 'x' }] }))).toBeNull();
  });

  test('keeps a line whose source or page it does not understand', () => {
    const line = { id: 'v1', role: 'vega', text: 'Tablo', flags: [] };
    const page = { html: '<table></table>' };
    const sent = [{ ...line, source: 'brain' }, { ...line, page: { file: 'x' } }, { ...line, page }];
    const parsed = parseVegaServerMessage(JSON.stringify({ type: 'history', lines: sent }));
    expect(parsed).toEqual({ type: 'history', lines: [line, line, { ...line, page }] });
    expect(parseVegaServerMessage(JSON.stringify({ type: 'transcript', final: true, ...sent[0] }))).toEqual({ type: 'transcript', final: true, ...line });
    expect(parseVegaServerMessage(JSON.stringify({ type: 'transcript', final: true, ...sent[2] }))).toEqual({ type: 'transcript', final: true, ...line, page });
  });

  test('parses every server message of the protocol', () => {
    const messages = [
      { type: 'state', state: 'thinking', voiceAvailable: true },
      { type: 'transcript', role: 'narrator', text: 'Bu biraz sürecek.', final: true, id: 'n1' },
      { type: 'transcript', role: 'vega', text: 'Takipte iş yok.', final: true, id: 'v1', source: 'fallback', flags: [] },
      { type: 'jobs', jobs: [{ id: 'j', hostId: 'local', hostLabel: 'Mac', sessionId: 's', title: 't', status: 'done', startedAt: 1, endedAt: 2 }] },
      { type: 'pending', item: null },
      { type: 'show', jobId: 'j', sessionId: 's', hostId: 'local' },
      { type: 'error', message: 'boom' },
      { type: 'audio.flush' },
      { type: 'activity', id: 'a1', jobId: 'j', hostLabel: 'Pi5', kind: 'approval', label: 'Pi5 · onay · npm test', at: 1 },
      { type: 'media', id: 'm1', jobId: null, kind: 'video', url: '/api/fs/raw?path=%2Fp%2Fa.mp4&directory=%2Fp', caption: 'a.mp4' },
    ];
    for (const message of messages) expect(parseVegaServerMessage(JSON.stringify(message))).toEqual(message);
  });

  test('reads what Always approve would cover', () => {
    const item = { id: 'p', jobId: 'j', kind: 'permission', title: 'bash', detail: 'rm x', critical: true, irreversible: true, approvalType: { kind: 'permission', tool: 'bash', rule: 'delete-rm', irreversible: true } };
    expect(parseVegaServerMessage(JSON.stringify({ type: 'pending', item }))).toEqual({ type: 'pending', item });
  });

  test('reads the conversation grant fields and treats a pending item without irreversible as reversible', () => {
    const state = { type: 'state', state: 'listening', voiceAvailable: true, grantAvailable: true, autoApprove: true, conversationId: 'c1', autoApproveBy: { platform: 'web', method: 'button' }, autoApproveExpiresInMs: 5 };
    expect(parseVegaServerMessage(JSON.stringify(state))).toEqual(state);
    const item = { id: 'p', jobId: 'j', kind: 'permission', title: 'bash', detail: 'ls', critical: false };
    expect(parseVegaServerMessage(JSON.stringify({ type: 'pending', item }))).toEqual({ type: 'pending', item: { ...item, irreversible: false } });
  });

  test('ignores malformed JSON, unknown types and wrong shapes', () => {
    expect(parseVegaServerMessage('{')).toBeNull();
    expect(parseVegaServerMessage(JSON.stringify({ type: 'future' }))).toBeNull();
    expect(parseVegaServerMessage(JSON.stringify({ type: 'state', state: 'dancing', voiceAvailable: true }))).toBeNull();
    expect(parseVegaServerMessage(JSON.stringify({ type: 'jobs', jobs: [{ id: 'j', status: 'paused' }] }))).toBeNull();
  });

  test('reads a job step of a kind it does not know as no step, and keeps the job', () => {
    const job = { id: 'j', hostId: 'local', hostLabel: 'Mac', sessionId: 's', title: 't', status: 'running', startedAt: 1 };
    const step = { kind: 'dance', detail: 'x' };
    expect(parseVegaServerMessage(JSON.stringify({ type: 'jobs', jobs: [{ ...job, step }] }))).toMatchObject({ jobs: [job] });
    expect(parseVegaServerMessage(JSON.stringify({ type: 'job.step', jobId: 'j', step }))).toEqual({ type: 'job.step', jobId: 'j', step: null });
  });
});
