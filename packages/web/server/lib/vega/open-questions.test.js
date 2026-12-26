import { describe, expect, it, vi } from 'vitest';

import { createOpenQuestions } from './open-questions.js';

const setup = (saved = () => null) => {
  const clock = { at: 1000 };
  const save = vi.fn();
  const publish = vi.fn();
  return { clock, save, publish, questions: createOpenQuestions({ save, saved, publish, now: () => clock.at }) };
};

describe('the question a chat waits on', () => {
  it('keeps one for each chat, the newest', () => {
    const { questions } = setup();
    questions.open('a', { id: 'q1' });
    questions.open('b', { id: 'q2' });
    questions.open('a', { id: 'q3' });
    expect([questions.current('a').id, questions.current('b').id]).toEqual(['q3', 'q2']);
  });

  it('closes only the question it is told', () => {
    const { questions, save } = setup();
    questions.open('a', { id: 'q1' });
    questions.close('a', 'q0');
    expect(questions.current('a').id).toBe('q1');
    questions.close('a');
    expect(questions.current('a')).toBeNull();
    expect(save).toHaveBeenLastCalledWith('a', { id: 'q1', open: false });
  });

  it('comes back from the log and is forgotten after half a day', () => {
    const { questions, clock } = setup((chat) => (chat === 'a' ? { id: 'q1', at: 1000 } : null));
    expect(questions.current('a').id).toBe('q1');
    clock.at += 12 * 60 * 60 * 1000;
    expect(questions.current('a')).toBeNull();
  });
});
