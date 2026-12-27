/**
 * WHAT WAS TYPED AND NEVER SENT IN AN EARLIER ROUND COMES BACK (Kirin, 2026-12-26). A ferret rewrites the whole item, so a new round is a new form:
 * what he had typed stands in it again, or it waits for the message box. Pure: strings in (the kept entries), one string out.
 *
 * - A field with the same id and kind; if there is none, the one field with the very same label and kind. A TEXT stays also when the question's
 *   words changed. A PICK stays only when the question and its options are the same: a Yes never stands under a question that was turned round.
 * - A typed text that fits no field is LEFT, with its old question. A pick that fits none is dropped: it means nothing without its question.
 * - Never over something he answered in this round, and never what the machine already took.
 */

import {
  type FormDraft,
  type FormField,
  fieldShape,
  isAnswered,
  keepForm,
  type KeptForm,
  type LeftWords,
  readKept,
} from './form-values.ts';

/** A long form's kept entry: its form, the fingerprint and title of each section when he answered, and the long texts that left. */
export interface LongEntry {
  readonly form: string;
  readonly sig: Readonly<Record<string, string>>;
  readonly titles: Readonly<Record<string, string>>;
  readonly wrote: Readonly<Record<string, { readonly title: string; readonly text: string }>>;
}

const EMPTY: LongEntry = { form: '', sig: {}, titles: {}, wrote: {} };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Reads a long form's entry; an empty one for anything else. */
export const longEntryOf = (raw: string): LongEntry => {
  if (raw === '') return EMPTY;
  try {
    const body: unknown = JSON.parse(raw);
    if (!isRecord(body) || typeof body.form !== 'string') return EMPTY;
    const strings = (value: unknown): Record<string, string> =>
      isRecord(value)
        ? Object.fromEntries(
            Object.entries(value).filter((pair): pair is [string, string] => typeof pair[1] === 'string'),
          )
        : {};
    const wrote: Record<string, { title: string; text: string }> = {};
    if (isRecord(body.wrote))
      for (const [id, each] of Object.entries(body.wrote))
        if (isRecord(each) && typeof each.title === 'string' && typeof each.text === 'string')
          wrote[id] = { title: each.title, text: each.text };
    return { form: body.form, sig: strings(body.sig), titles: strings(body.titles), wrote };
  } catch {
    return EMPTY;
  }
};

/** An entry of either form, as one thing. */
const entryOf = (raw: string): { readonly kept: KeptForm | undefined; readonly long: LongEntry } => {
  const long = longEntryOf(raw);
  return { long, kept: readKept(long === EMPTY ? raw : long.form) };
};

/** One question as the kept shape says it. */
interface Asked {
  readonly id: string;
  readonly type: string;
  readonly label: string;
  readonly shape: string;
}

const askedOf = (shape: string): Asked | undefined => {
  try {
    const [id, type, label] = JSON.parse(shape) as unknown[];
    return typeof id === 'string' && typeof type === 'string' && typeof label === 'string'
      ? { id, type, label, shape }
      : undefined;
  } catch {
    return undefined;
  }
};

/** The words of a shape without the id: the same question and the same options under another id. */
const withoutId = (shape: string): string => JSON.stringify((JSON.parse(shape) as unknown[]).slice(1));

const sameList = (a: readonly string[], b: readonly string[]): boolean =>
  [...a].sort().join('\u0000') === [...b].sort().join('\u0000');

/** Whether the machine took exactly this for the field. */
const wasTaken = (taken: unknown, value: string | readonly string[]): boolean =>
  typeof value === 'string'
    ? typeof taken === 'string' && taken.trim() === value.trim()
    : Array.isArray(taken) && sameList(taken.map(String), value);

export interface EarlierRound {
  /** What this device kept for it: a form's entry or a long form's. */
  readonly raw: string;
  /** What the machine took in that round, by field id. */
  readonly taken: Readonly<Record<string, unknown>>;
}

export interface CarryInput {
  /** The fields of the round that is open now; none for a round that is no form. */
  readonly fields: readonly FormField[];
  /** A long form: its sections' fingerprints and titles now. */
  readonly sections?: {
    readonly sig: Readonly<Record<string, string>>;
    readonly titles: Readonly<Record<string, string>>;
  };
  /** What is kept for the open round. */
  readonly current: string;
  /** The rounds before it, the newest first. */
  readonly earlier: readonly EarlierRound[];
}

/** The entry of the open round with everything of the earlier ones in it; `undefined` when they hold nothing. */
export const carryWords = ({ fields, sections, current, earlier }: CarryInput): string | undefined => {
  const here = entryOf(current);
  const draft: Record<string, string | readonly string[]> = { ...(here.kept?.draft ?? {}) };
  const before = new Set(here.kept?.before ?? []);
  const left: LeftWords[] = [...(here.kept?.left ?? [])];
  const leave = (words: LeftWords): void => {
    if (left.some(had => had.question === words.question && had.answer.trim() === words.answer.trim())) return;
    left.push(words);
  };
  let found = false;
  for (const { raw, taken } of earlier) {
    const { kept, long } = entryOf(raw);
    if (kept === undefined && Object.keys(long.wrote).length === 0) continue;
    found = true;
    const asked = (kept?.shapes ?? []).flatMap(shape => askedOf(shape) ?? []);
    for (const each of asked) {
      const value = kept !== undefined && Object.hasOwn(kept.draft, each.id) ? kept.draft[each.id] : undefined;
      if (value === undefined || value.length === 0) continue;
      if (Object.hasOwn(taken, each.id) && wasTaken(taken[each.id], value)) continue;
      const question = long.titles[each.id] ?? each.label;
      const named = fields.filter(field => field.label === each.label && field.type === each.type);
      const field =
        fields.find(one => one.id === each.id && one.type === each.type) ?? (named.length === 1 ? named[0] : undefined);
      if (each.type === 'text') {
        const text = value as string;
        if (text.trim() === '') continue;
        if (field !== undefined && !isAnswered(field, draft)) {
          draft[field.id] = text;
          before.add(field.id);
        } else if (field === undefined || draft[field.id] !== text) leave({ id: each.id, question, answer: text });
        continue;
      }
      // A long form's question mostly stands in its section's body: the fingerprint says whether that is the same too.
      const sameWords = sections === undefined || (field !== undefined && long.sig[each.id] === sections.sig[field.id]);
      if (
        field !== undefined &&
        sameWords &&
        withoutId(fieldShape(field)) === withoutId(each.shape) &&
        !isAnswered(field, draft)
      ) {
        draft[field.id] = value;
        before.add(field.id);
      }
    }
    for (const words of kept?.left ?? []) if (words.picked !== true) leave(words);
    for (const [id, words] of Object.entries(long.wrote)) leave({ id, question: words.title, answer: words.text });
  }
  if (!found) return undefined;
  const form = keepForm(fields, draft, left, [...before]);
  return sections === undefined
    ? form
    : JSON.stringify({
        form,
        // The fingerprints he answered under stay; a field filled in just now stands under the words of now.
        sig: { ...sections.sig, ...here.long.sig },
        titles: { ...sections.titles, ...here.long.titles },
        wrote: here.long.wrote,
      } satisfies LongEntry);
};

/** One typed text with the question it was typed for. */
export interface TypedFor {
  readonly question: string;
  readonly answer: string;
}

/** The typed words an entry holds that stand in no field. */
export const leftTyped = (raw: string): readonly TypedFor[] => {
  const { kept, long } = entryOf(raw);
  const typed = [
    ...(kept?.left ?? []).filter(each => each.picked !== true),
    ...Object.values(long.wrote).map(each => ({ question: each.title, answer: each.text })),
  ].filter(each => each.answer.trim() !== '');
  return typed.filter(
    (each, at) =>
      typed.findIndex(had => had.question === each.question && had.answer.trim() === each.answer.trim()) === at,
  );
};

/** The entry without them (and without the picks that lost their question): the message box holds them now. */
export const withoutLeft = (raw: string): string => {
  const { kept, long } = entryOf(raw);
  if (kept === undefined && long === EMPTY) return raw;
  const { left: _left, ...rest } = kept ?? { shapes: [], draft: {} as FormDraft };
  const form = JSON.stringify(rest);
  if (long === EMPTY) return Object.keys(rest.draft).length === 0 ? '' : form;
  return Object.keys(rest.draft).length === 0 ? '' : JSON.stringify({ ...long, form, wrote: {} } satisfies LongEntry);
};

/** The words as they stand in the message box: each with its old question over it, so a line never answers another question. */
export const boxWords = (typed: readonly TypedFor[]): string =>
  typed.map(each => `${each.question}\n${each.answer.trim()}`).join('\n\n');
