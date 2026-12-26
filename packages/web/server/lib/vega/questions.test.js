import { describe, expect, it } from 'vitest';

import { answeredPairs, formReply, matchOption, questionHead, questionsOfForm, takeQuestion } from './questions.js';

const FORM = {
  id: 'form_1',
  fields: [
    { key: 'color', type: 'string', title: 'Renk', description: 'Hangi renk olsun?', required: true, custom: true, options: [{ value: 'red', label: 'Kırmızı', description: 'Sıcak' }, { value: 'blue', label: 'Mavi' }] },
    { key: 'pages', type: 'multiselect', title: 'Hangi sayfalar?', options: [{ value: 'home', label: 'Ana sayfa' }, { value: 'about', label: 'Hakkında' }] },
    { key: 'count', type: 'integer', title: 'Kaç tane?' },
    { key: 'dark', type: 'boolean', title: 'Koyu tema da olsun mu?', when: [{ key: 'color', op: 'eq', value: 'blue' }] },
  ],
};

describe('the question block of a reply', () => {
  it('parts the question, its context and its options from what is said', () => {
    const { text, question } = takeQuestion('Mail taslağı hazır.\n<soru>Taslağı açayım mı?\nHenüz cevap gelmemiş.\n- Evet, aç\n- Yarın | Sabah dokuzda\n</soru>');
    expect(text).toBe('Mail taslağı hazır.');
    expect(question).toEqual({
      text: 'Taslağı açayım mı?',
      detail: 'Henüz cevap gelmemiş.',
      options: [{ value: 'Evet, aç', label: 'Evet, aç' }, { value: 'Yarın', label: 'Yarın', description: 'Sabah dokuzda' }],
      multiple: false,
    });
  });

  it.each(['Ne güzel, değil mi?', 'Bitti. Başka bir şey var mı?', ''])('leaves "%s" as it is', (reply) => {
    expect(takeQuestion(reply)).toEqual({ text: reply, question: null });
  });

  it('makes up no options for an open question and drops a single one', () => {
    expect(takeQuestion('<soru>Hangi gün?</soru>').question).toMatchObject({ options: [], multiple: false });
    expect(takeQuestion('<soru coklu>Hangi gün?\n- Salı\n</soru>').question).toMatchObject({ options: [], multiple: false });
  });

  it('reads several choices, a block cut off at its end and a question said twice', () => {
    expect(takeQuestion('<soru coklu>Hangileri?\n- A\n- B\n</soru>').question.multiple).toBe(true);
    expect(takeQuestion('Tamam. <soru>Hangi gün?\n- Salı\n- Cuma').question.options).toHaveLength(2);
    expect(takeQuestion('Tamam. Hangi gün?\n<soru>Hangi gün?</soru>').text).toBe('Tamam.');
  });

  it('gives the question as soon as its line is whole', () => {
    expect(questionHead('Tamam. <soru>Hangi g')).toBeNull();
    expect(questionHead('Tamam. <soru>Hangi gün?\n- Sa')).toBe('Hangi gün?');
    expect(questionHead('<soru>Hangi gün?</soru>')).toBe('Hangi gün?');
  });
});

describe('the questions of a form', () => {
  it('carries options, descriptions, several choices and conditions', () => {
    const [color, pages, count, dark] = questionsOfForm(FORM);
    expect(color).toEqual({ key: 'color', title: 'Renk', text: 'Hangi renk olsun?', options: [{ value: 'red', label: 'Kırmızı', description: 'Sıcak' }, { value: 'blue', label: 'Mavi' }], multiple: false, custom: true, required: true });
    expect(pages).toMatchObject({ multiple: true, custom: false });
    expect(count).toMatchObject({ options: [], custom: true });
    expect(dark).toMatchObject({ options: [{ label: 'Evet' }, { label: 'Hayır' }], when: [{ key: 'color', op: 'eq', value: 'blue' }] });
  });

  it('hides secrets in what is read', () => {
    const [question] = questionsOfForm({ fields: [{ key: 'a', type: 'string', title: 'gizli', options: [{ value: 'gizli', label: 'gizli' }] }] }, (text) => text.replace('gizli', '***'));
    expect(question).toMatchObject({ text: '***', options: [{ value: 'gizli', label: '***' }] });
  });

  it('gives the engine the types it asked for', () => {
    expect(formReply(FORM, { color: 'blue', pages: ['home', 'about'], count: '3', dark: 'true' })).toEqual({ color: 'blue', pages: ['home', 'about'], count: 3, dark: true });
  });

  it('leaves out a question that was not asked', () => {
    expect(formReply(FORM, { color: 'red', dark: 'true' })).toEqual({ color: 'red' });
  });

  it.each([
    [{ pages: ['home'] }, 'Cevapsız soru kaldı: Renk'],
    [{ color: 'red', count: 'üç' }, 'Bu sorunun cevabı bir sayı olmalı.'],
    [{ color: 'blue', dark: 'belki' }, 'Bu soruya evet ya da hayır denir.'],
  ])('refuses %j', (answers, message) => {
    expect(() => formReply(FORM, answers)).toThrow(message);
  });

  it('writes the answers in the words the user saw', () => {
    expect(answeredPairs(questionsOfForm(FORM), { color: 'red', pages: ['home', 'about'], dark: 'true' })).toEqual([
      { question: 'Hangi renk olsun?', answer: 'Kırmızı' },
      { question: 'Hangi sayfalar?', answer: 'Ana sayfa, Hakkında' },
    ]);
  });
});

describe('an option named aloud', () => {
  const question = { options: ['Evet, hazırla', 'Yarın sabah', 'Yarın akşam'].map((label) => ({ value: label, label })) };

  it.each([['evet', 'Evet, hazırla'], ['Yarın sabah.', 'Yarın sabah']])('takes "%s"', (said, label) => {
    expect(matchOption(question, said).label).toBe(label);
  });

  it.each(['yarın', 'evet ama önce maili oku', 'ha', ''])('does not guess from "%s"', (said) => {
    expect(matchOption(question, said)).toBeNull();
  });
});
