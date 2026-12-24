export const QUESTION_FORMAT = [
  '<soru>Bugün için kısa bir hatırlatma hazırlayayım mı?',
  '- Evet, hazırla',
  '- Yarın hazırla | Sabah dokuzda gönderilir',
  '- Hayır',
  '</soru>',
].join('\n');

const QUESTION = /<soru(\s+coklu)?\s*>([\s\S]*?)(?:<\/soru>|$)/;
const OTHER_QUESTIONS = /<\/?soru[^>]*>/g;
const OPTION_LINE = /^[-*•]\s+(.+)$/u;
const MAX_OPTIONS = 8;
const ANSWER_KEY = 'answer';

const plain = (text) => text.replace(/<\/?[a-z][^<>]*>/giu, ' ').replace(/\*\*|`/g, '').replace(/\s+/g, ' ').trim();

const readOption = (line) => {
  const [label, ...rest] = line.split('|');
  const description = plain(rest.join('|'));
  return { label: plain(label), ...(description ? { description } : {}) };
};

const readBlock = (body, multiple) => {
  const lines = body.split('\n').map((line) => line.trim()).filter(Boolean);
  const text = plain(lines[0] ?? '');
  if (!text) return null;
  const options = new Map();
  const context = [];
  for (const line of lines.slice(1)) {
    const option = line.match(OPTION_LINE);
    if (!option) {
      context.push(plain(line));
      continue;
    }
    const { label, ...extra } = readOption(option[1]);
    if (label && options.size < MAX_OPTIONS) options.set(label, { value: label, label, ...extra });
  }
  // A single option is no choice.
  const choices = options.size > 1 ? [...options.values()] : [];
  return { text, detail: context.join(' '), options: choices, multiple: multiple && choices.length > 0 };
};

export function takeQuestion(reply) {
  const text = String(reply ?? '');
  const match = text.match(QUESTION);
  if (!match) return { text, question: null };
  const question = readBlock(match[2], Boolean(match[1]));
  const rest = text.replace(QUESTION, ' ').replace(OTHER_QUESTIONS, ' ');
  return { text: (question ? rest.replace(question.text, ' ') : rest).trim(), question };
}

export function questionHead(text) {
  const match = text.match(/<soru(?:\s+coklu)?\s*>\s*([^\n<]+)(?:\n|<\/soru>)/);
  return match ? plain(match[1]) || null : null;
}

/** For an app without question cards, which would otherwise not learn the options. */
export const questionInWords = ({ text, options }) => (options.length > 0 ? `${text} Seçenekler: ${options.map(({ label }) => label).join(', ')}.` : text);

export const questionItem = (id, question) => ({
  id,
  jobId: 'vega',
  kind: 'form',
  title: question.text,
  detail: question.detail,
  questions: question.questions ?? [
    { key: ANSWER_KEY, text: question.text, options: question.options, multiple: question.multiple, custom: true },
  ],
});

const YES_NO = [{ value: 'true', label: 'Evet' }, { value: 'false', label: 'Hayır' }];
const DONE = [{ value: 'true', label: 'Tamamladım' }];

const fieldOptions = (field) => {
  if (field.type === 'boolean') return YES_NO;
  if (field.type === 'external') return DONE;
  return (field.options ?? []).map(({ value, label, description }) => ({ value: String(value), label: label || String(value), ...(description ? { description } : {}) }));
};

export const questionsOfForm = (form, mask = (text) => text) =>
  (form?.fields ?? []).map((field) => {
    const options = fieldOptions(field).map((option) => ({
      ...option,
      label: mask(option.label),
      ...(option.description ? { description: mask(option.description) } : {}),
    }));
    const text = field.description || field.title || field.key;
    return {
      key: field.key,
      ...(field.description && field.title ? { title: mask(field.title) } : {}),
      text: mask(text),
      options,
      multiple: field.type === 'multiselect',
      custom: options.length === 0 || Boolean(field.custom),
      required: Boolean(field.required),
      ...(field.url ? { url: field.url } : {}),
      ...(field.when?.length ? { when: field.when.map(({ key, op, value }) => ({ key, op, value: String(value) })) } : {}),
    };
  });

const asList = (value) => (Array.isArray(value) ? value : [value]).map((entry) => String(entry ?? '').trim()).filter(Boolean);

const isAsked = (question, answers) =>
  (question.when ?? []).every(({ key, op, value }) => {
    const given = asList(answers[key]);
    return given.length > 0 && given.includes(value) === (op === 'eq');
  });

const typedAnswer = (field, values) => {
  if (field.type === 'multiselect') return values;
  if (field.type === 'boolean' || field.type === 'external') {
    const word = values[0].toLocaleLowerCase('tr');
    if (word === 'true' || word === 'evet') return true;
    if (word === 'false' || word === 'hayır') return false;
    throw new Error('Bu soruya evet ya da hayır denir.');
  }
  if (field.type === 'number' || field.type === 'integer') {
    const number = Number(values[0].replace(',', '.'));
    if (!Number.isFinite(number) || (field.type === 'integer' && !Number.isInteger(number))) throw new Error('Bu sorunun cevabı bir sayı olmalı.');
    return number;
  }
  return values.join(', ');
};

export function formReply(form, answers) {
  const questions = questionsOfForm(form);
  const reply = {};
  form.fields.forEach((field, index) => {
    if (!isAsked(questions[index], answers)) return;
    const values = asList(answers[field.key]);
    if (values.length > 0) reply[field.key] = typedAnswer(field, values);
    else if (field.required) throw new Error(`Cevapsız soru kaldı: ${field.title || field.key}`);
  });
  if (Object.keys(reply).length === 0) throw new Error('Cevap boş.');
  return reply;
}

export const answeredPairs = (questions, answers) =>
  questions
    .filter((question) => isAsked(question, answers))
    .map((question) => ({
      question: question.text,
      answer: asList(answers[question.key])
        .map((value) => question.options.find((option) => option.value === value)?.label ?? value)
        .join(', '),
    }))
    .filter((pair) => pair.answer);

const words = (text) => text.toLocaleLowerCase('tr').replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/u).filter(Boolean).join(' ');

export function matchOption(question, sentence) {
  const said = words(sentence);
  if (!said) return null;
  const options = question.options.map((option) => ({ option, label: words(option.label) }));
  const exact = options.find(({ label }) => label === said);
  if (exact) return exact.option;
  const starting = options.filter(({ label }) => label.startsWith(`${said} `));
  return starting.length === 1 ? starting[0].option : null;
}
