import { formWords } from '@ferretry/core-asks/contract';
import type { Question } from '../../../contract/index.ts';
import type { StructuredQuestionAnswer } from '../../seams/protocol.ts';

/** What a question the owner left blank is answered: every question is optional, so the form still goes in one go. */
const SKIPPED_ANSWER = 'skipped';

/** What the owner's answer on the Agenda said, as the Agenda recorded it: a form's values by field id, or plain words. */
export interface AgendaAnswerSaid {
  readonly values?: Readonly<Record<string, string>> | undefined;
  readonly text?: string | undefined;
}

export type AgendaAnswerMapping =
  | {
      readonly ok: true;
      readonly answers: readonly StructuredQuestionAnswer[];
      /** Words that go to the ferret as an ordinary message once the form has gone: the owner's own words beside a pick. */
      readonly followedBy?: string;
    }
  | { readonly ok: false; readonly reason: string };

type Asked = Pick<Question, 'options' | 'multiple' | 'header' | 'text'>;

/**
 * The form the board makes of a question, one field for each question it asks (the first, then each of `more`): the same
 * fields `questionFields` of the question card builds, so a name is named as the card names it.
 */
const fieldsOf = (asked: readonly Asked[]) =>
  asked.map((each, index) => ({
    id: String(index + 1),
    type: 'text',
    label: each.text.trim() === '' ? 'Your answer' : each.text,
    ...(each.header === undefined || each.header.trim() === '' ? {} : { name: each.header }),
  }));

/** What the card's words say for a field left empty, and the text of every line before its value, both taken from `formWords` itself. */
const SKIPPED = formWords([{ id: '1', type: 'text', label: 'x' }] as never, []).replace(/^1\. x: /u, '');
const linePrefixes = (asked: readonly Asked[]): readonly string[] =>
  formWords(fieldsOf(asked) as never, [])
    .split('\n')
    .map(line => line.slice(0, line.length - SKIPPED.length));

/**
 * A form card answered in WORDS (a page that holds no small ids for it sends the card's own numbered lines, `1. Part 1: Blue`,
 * `(skipped)` for a field left empty, then the typed words after an empty line). Read by the exact shape `formWords` makes of THIS
 * question — every part in order, by its number and its very name; a value runs to the line that begins the next part (the last
 * one to the empty line), so a value with a line break is still that value. `undefined` when it does not begin like the shape, so
 * a reply that merely begins with a number is still a reply; `'refuse'` when it begins exactly like the shape but does not fit it
 * to its end, because typing the card's own lines into the form as the owner's words is the fault this exists to prevent.
 */
function readFormWords(
  asked: readonly Asked[],
  text: string,
): { readonly values: readonly string[]; readonly words: string } | 'refuse' | undefined {
  const lines = text.split('\n');
  const prefixes = linePrefixes(asked);
  if (prefixes.length !== asked.length || prefixes.length === 0) return undefined;
  const begins = lines[0]?.startsWith(prefixes[0] ?? '\u0000') === true;
  const values: string[] = [];
  let at = 0;
  for (const [index, prefix] of prefixes.entries()) {
    const line = lines[at];
    if (line === undefined || !line.startsWith(prefix)) return begins ? 'refuse' : undefined;
    const next = prefixes[index + 1];
    const value = [line.slice(prefix.length)];
    at += 1;
    while (at < lines.length) {
      const following = lines[at] ?? '';
      if (next === undefined ? following === '' : following.startsWith(next)) break;
      value.push(following);
      at += 1;
    }
    const joined = value.join('\n').trim();
    values.push(joined === SKIPPED ? '' : joined);
  }
  const rest = lines.slice(at);
  if (rest.length > 0 && rest[0] !== '') return begins ? 'refuse' : undefined;
  return { values, words: rest.join('\n').trim() };
}

/**
 * Whether an owner act carries the owner's WORDS for a form: a clarification, a choice, or a form's own values. A
 * dismissal, a bare "done", a rejection, an approval or a "needs more info" is an act on the card, not an answer, so it
 * types nothing (the question is left to the chat). The Agenda's feed lists every owner act, so this is decided here.
 */
export const carriesFormWords = (answer: { readonly effect: string; readonly values?: unknown }): boolean =>
  answer.effect === 'clarify' || answer.effect === 'choose' || answer.values !== undefined;

/** The questions one tool call asked, in order: the first, then each of `more`. */
const askedOf = (question: Question): readonly Asked[] => [question, ...(question.more ?? [])];

/**
 * The pick-many field's value is its labels joined with ", " (the Agenda records one text per field). Read it back
 * against the labels the question offers, longest first, so a label that itself holds ", " is not cut in two. Anything
 * the options do not account for entirely is the owner's own words.
 */
function pickedLabels(value: string, offered: readonly string[]): readonly string[] | undefined {
  const known = [...offered].sort((a, b) => b.length - a.length);
  const picked: string[] = [];
  let rest = value;
  while (rest !== '') {
    const label = known.find(each => rest === each || rest.startsWith(`${each}, `));
    if (label === undefined) return undefined;
    picked.push(label);
    rest = rest === label ? '' : rest.slice(label.length + 2);
  }
  return picked.length > 0 && new Set(picked).size === picked.length ? picked : undefined;
}

/** One question's answer from the words the owner gave it: an offered option is a selection, anything else is typed. */
function answerFor(asked: Asked, said: string): StructuredQuestionAnswer {
  const words = said.trim();
  if (words === '') return { kind: 'other', text: SKIPPED_ANSWER };
  const offered = asked.options.map(option => option.label);
  if (asked.multiple) {
    const labels = pickedLabels(words, offered);
    if (labels !== undefined) return { kind: 'selection', labels: [...labels] };
  } else if (offered.includes(words)) return { kind: 'selection', labels: [words] };
  return { kind: 'other', text: words };
}

/**
 * A plain numbered reply — `1. EU`, then `3. yes` on a later line — as one answer per question, in order (v4's
 * `plainNumberedAnswers`): a number starts an answer that runs until the next, and a question with no number is
 * skipped. `undefined` unless the reply STARTS with a number and every number rises and stays within the questions:
 * nothing is guessed from prose.
 */
function numberedAnswers(text: string, count: number): readonly string[] | undefined {
  const found = new Map<number, string[]>();
  let current: string[] | undefined;
  let last = 0;
  for (const line of text.split('\n')) {
    // A number counts only with a space or the line's end after it: "1.5 GB" is prose, not answer 1.
    const head = /^\s*(\d+)[.)](?:\s+(.*))?$/u.exec(line);
    const number = head === null ? Number.NaN : Number(head[1]);
    if (head !== null) {
      if (number <= last || number > count) return undefined;
      last = number;
      current = [head[2] ?? ''];
      found.set(number, current);
    } else if (current === undefined) {
      if (line.trim() !== '') return undefined;
    } else current.push(line);
  }
  if (found.size === 0) return undefined;
  return Array.from({ length: count }, (_, index) => (found.get(index + 1) ?? []).join('\n').trim());
}

/**
 * The owner's answer on the Agenda, as the answers the question's own form is driven with (v4's
 * `harnessQuestionAnswers`). A form card names its fields `1`, `2`, … in the order the questions were asked, so field
 * N is exactly question N; a card that could not be a form (a reply) carries plain words, which answer a single
 * question directly and several questions only when they are numbered. Never a guess: what cannot be mapped is refused
 * with the reason, and the card stays open.
 */
export function agendaAnswers(question: Question, said: AgendaAnswerSaid): AgendaAnswerMapping {
  const asked = askedOf(question);
  const { values } = said;
  if (values !== undefined) {
    const unknown = Object.keys(values).find(id => !asked.some((_, index) => id === String(index + 1)));
    if (unknown !== undefined)
      return { ok: false, reason: `the answer names a field (${unknown}) the question does not have` };
    return { ok: true, answers: asked.map((each, index) => answerFor(each, values[String(index + 1)] ?? '')) };
  }
  const text = said.text?.trim() ?? '';
  const form = readFormWords(asked, text);
  if (form === 'refuse')
    return {
      ok: false,
      reason:
        'the reply begins like the question’s own numbered lines but does not match all of them, so nothing was typed; send each part again as its own line',
    };
  if (form !== undefined) {
    // The words are the owner's own; the form takes ONE answer for each question, so words are never typed as the
    // numbered lines they came with, and never dropped: they either are the answer or the answer is refused.
    const picks = asked.map((each, index) => answerFor(each, form.values[index] ?? ''));
    if (form.words === '') return { ok: true, answers: picks };
    // One question, nothing picked: the words are the answer. Otherwise the picks go through the form, and the words follow
    // as an ordinary message once it has gone (the way the chat sends them), never typed into the form.
    if (asked.length === 1 && (form.values[0] ?? '') === '')
      return { ok: true, answers: asked.map(each => answerFor(each, form.words)) };
    return { ok: true, answers: picks, followedBy: form.words };
  }
  const [only] = asked;
  if (only !== undefined && asked.length === 1) return { ok: true, answers: [answerFor(only, text)] };
  const parts = numberedAnswers(text, asked.length);
  if (parts === undefined)
    return {
      ok: false,
      reason: `the reply does not number its answers to the ${asked.length} questions (1. …, 2. …)`,
    };
  return { ok: true, answers: asked.map((each, index) => answerFor(each, parts[index] ?? '')) };
}
