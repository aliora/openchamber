import { z } from 'zod';

export const formAnswerSchema = z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]));

const toChoice = ({ label, description }) => (description ? { value: label, label, description } : { value: label, label });

const toField = ({ id, header, question, options = [], multiple = false, custom = false }) => {
  const field = { key: id, title: header || question, required: true };
  if (header) field.description = question;
  if (options.length === 0) return { ...field, type: 'string' };
  return { ...field, type: multiple ? 'multiselect' : 'string', options: options.map(toChoice), custom };
};

export const toQuestionForm = (sessionId, { requestId, title, questions }) => ({
  id: requestId,
  sessionID: sessionId,
  title: title ?? '',
  fields: questions.map(toField),
});

export const toQuestionAnswers = (answer) => Object.fromEntries(
  Object.entries(answer).map(([key, value]) => [key, (Array.isArray(value) ? value : [value]).map(String)]),
);

/** `answers` with the origin note after the last given one: an engine takes nothing else with an answer. */
export const withOriginNote = (answers, note) => {
  const last = Object.keys(answers).findLast((key) => answers[key].length > 0);
  return last ? { ...answers, [last]: [...answers[last], note] } : answers;
};

/** A CLI repeats the answers in the tool result, as plain text or as JSON. The chat shows that result without the note. */
export const withoutOriginNote = (output, note) => {
  const quoted = JSON.stringify(note);
  return [`, ${note}`, `, ${quoted.slice(1, -1)}`, `,${quoted}`].reduce((text, form) => text.replaceAll(form, ''), output);
};
