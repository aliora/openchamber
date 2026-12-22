import { describe, expect, it } from 'vitest';

import { createReplyStream } from './reply-stream.js';

const stream = (...deltas) => {
  const said = [];
  const reply = createReplyStream((sentence) => said.push(sentence));
  for (const delta of deltas) reply.push(delta);
  return { said, reply };
};

describe('createReplyStream', () => {
  it('gives a sentence as soon as the next word starts', () => {
    const { said, reply } = stream('Derleme bit', 'ti. Testler', ' geçti.');
    expect(said).toEqual(['Derleme bitti.']);
    expect(reply.finish()).toEqual({ text: 'Derleme bitti. Testler geçti.', handoff: null });
    expect(said).toEqual(['Derleme bitti.', 'Testler geçti.']);
  });

  it('does not cut a decimal number', () => {
    const { said, reply } = stream('Yük 3.', '5 oldu. ');
    expect(said).toEqual(['Yük 3.5 oldu.']);
    reply.finish();
    expect(said).toHaveLength(1);
  });

  it('never speaks the handoff, also when its tag arrives in pieces', () => {
    const { said, reply } = stream('Hemen bakıyorum.', ' <dev', 'ret>Mac diskine bak.</dev', 'ret>');
    expect(reply.finish().handoff).toBe('Mac diskine bak.');
    expect(said).toEqual(['Hemen bakıyorum.']);
  });

  it('hands over even when the reply has no spoken part', () => {
    const { said, reply } = stream('<devret>Loglara bak</devret>');
    expect(reply.finish().handoff).toBe('Loglara bak');
    expect(said).toEqual([]);
  });
});
