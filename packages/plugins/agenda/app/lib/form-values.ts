/**
 * THE ANSWERS OF A FORM, as the page keeps and sends them. Pure: nothing here reads the screen, the clock or the daemon.
 *
 * A form round (`action.type === 'form'`) is answered with `{ type: 'form', values }` (`AgendaReplyInputSchema`): one string a
 * field, a pick-many field a LIST of the option labels it picked, `Yes` / `No` for a yes/no. A field nobody answered is left
 * OUT of `values`, never sent as an empty string. NOTHING is required (&F922): the owner may send any subset, so no field is "needed" and
 * nothing is invented for one he left alone; what he did not answer the ferret reads as left empty.
 */

import type { AgendaRound } from './agenda-round.ts';

type FormAction = Extract<AgendaRound['action'], { readonly type: 'form' }>;
export type FormField = FormAction['fields'][number];

/** What is picked, by field id. A field with nothing picked has no entry. */
export type FormDraft = Readonly<Record<string, string | readonly string[]>>;
type FormValues = Readonly<Record<string, string | readonly string[]>>;
export type FormReply = { readonly type: 'form'; readonly values: FormValues };

/** The words a yes/no field answers with: the daemon accepts these two and nothing else. */
export const YES_NO = ['Yes', 'No'] as const;

/** A pick-one field of this many options or more is a drop-down; fewer are cards on the page. */
export const DROP_DOWN_FROM = 6;

/** The labels a field offers, in order. */
export const optionsOf = (field: FormField): readonly string[] =>
  field.type === 'yesno' ? YES_NO : (field.options ?? []).map(option => option.label);

/** What the owner has picked or typed for a field, cleaned: a blank text, or a list with nothing in it, is nothing. */
const answerOf = (field: FormField, draft: FormDraft): string | readonly string[] | undefined => {
  const value = Object.hasOwn(draft, field.id) ? draft[field.id] : undefined;
  if (value === undefined) return undefined;
  if (field.type === 'many') {
    const picked = typeof value === 'string' ? [value] : value;
    const offered = optionsOf(field);
    // The page's own order, one of each, and only what the field offers.
    const clean = offered.filter(label => picked.includes(label));
    return clean.length === 0 ? undefined : clean;
  }
  if (typeof value !== 'string') return undefined;
  if (field.type === 'text') return value.trim() === '' ? undefined : value.trim();
  return optionsOf(field).includes(value) ? value : undefined;
};

/** Whether the field has an answer in the draft. */
export const isAnswered = (field: FormField, draft: FormDraft): boolean => answerOf(field, draft) !== undefined;

/** How many fields are answered, of how many. */
export const answeredCount = (
  fields: readonly FormField[],
  draft: FormDraft,
): { readonly answered: number; readonly total: number } => ({
  answered: fields.filter(field => isAnswered(field, draft)).length,
  total: fields.length,
});

/** The reply: only the answered fields, a pick-many as a list, text trimmed. */
export const formReply = (fields: readonly FormField[], draft: FormDraft): FormReply => {
  const values: Record<string, string | readonly string[]> = {};
  for (const field of fields) {
    const answer = answerOf(field, draft);
    if (answer !== undefined) values[field.id] = answer;
  }
  return { type: 'form', values };
};

/** Sets one field: `undefined` (or nothing picked) takes it out of the draft. */
export const withAnswer = (draft: FormDraft, id: string, answer: string | readonly string[] | undefined): FormDraft => {
  const { [id]: _gone, ...rest } = draft;
  const empty = answer === undefined || answer === '' || (typeof answer !== 'string' && answer.length === 0);
  return empty ? rest : { ...rest, [id]: answer };
};

// ─── what is kept, and what survives a rewritten round ───────────────────────────────────────────────────────

/**
 * What identifies a field for keeping its answer: id, type, the QUESTION (its label and short name: "Delete it?" turned "Keep it?" keeps
 * a Yes that now means the opposite) and the options WITH what each one means (a label that stayed over a changed explanation is another option).
 */
const fieldShape = (field: FormField): string =>
  JSON.stringify([
    field.id,
    field.type,
    field.label,
    field.name ?? null,
    field.type === 'yesno' ? YES_NO : (field.options ?? []).map(option => [option.label, option.description ?? null]),
  ]);

/** The draft with the round it was made for, so a rewritten round can be told from the same one. */
export interface KeptForm {
  readonly shapes: readonly string[];
  readonly draft: FormDraft;
}

export const keepForm = (fields: readonly FormField[], draft: FormDraft): string =>
  JSON.stringify({ shapes: fields.map(fieldShape), draft } satisfies KeptForm);

const isDraft = (value: unknown): value is FormDraft =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  Object.values(value).every(
    each => typeof each === 'string' || (Array.isArray(each) && each.every(item => typeof item === 'string')),
  );

/** Reads what {@link keepForm} wrote; nothing (not an error) when it is empty or not that. */
export const readKept = (text: string): KeptForm | undefined => {
  if (text === '') return undefined;
  try {
    const body = JSON.parse(text) as Partial<KeptForm> | null;
    if (body === null || !Array.isArray(body.shapes) || !body.shapes.every(each => typeof each === 'string'))
      return undefined;
    return isDraft(body.draft) ? { shapes: body.shapes, draft: body.draft } : undefined;
  } catch {
    return undefined;
  }
};

export interface Restored {
  readonly draft: FormDraft;
  /** The form is not the one the draft was made for, and the owner had answered something. Said once. */
  readonly changed: boolean;
}

/**
 * The draft to start from. The same form gives back every answer; a rewritten one keeps only the answers of fields whose id,
 * type and options are the same as they were.
 */
export const restoreDraft = (fields: readonly FormField[], kept: KeptForm | undefined): Restored => {
  if (kept === undefined) return { draft: {}, changed: false };
  const before = new Set(kept.shapes);
  const now = fields.map(fieldShape);
  const same = kept.shapes.length === now.length && now.every((shape, at) => shape === kept.shapes[at]);
  if (same) return { draft: kept.draft, changed: false };
  const draft: Record<string, string | readonly string[]> = {};
  for (const field of fields) {
    const answer = before.has(fieldShape(field)) ? answerOf(field, kept.draft) : undefined;
    if (answer !== undefined) draft[field.id] = answer;
  }
  return { draft, changed: Object.keys(kept.draft).length > 0 };
};

/** What a kept draft holds, question by question, with each question as it was WHEN he answered it (its label is in the kept shape). */
export const keptQuestions = (
  kept: KeptForm,
): readonly { readonly id: string; readonly question: string; readonly answer: string }[] => {
  const out: { id: string; question: string; answer: string }[] = [];
  for (const shape of kept.shapes) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(shape);
    } catch {
      continue;
    }
    if (!Array.isArray(parsed) || typeof parsed[0] !== 'string' || typeof parsed[2] !== 'string') continue;
    const [id, , label] = parsed as [string, unknown, string];
    if (!Object.hasOwn(kept.draft, id)) continue;
    const value = kept.draft[id];
    const answer = (typeof value === 'string' ? value : (value ?? []).join(', ')).trim();
    if (answer !== '') out.push({ id, question: label, answer });
  }
  return out;
};

/** The ids of the fields that are STILL the question the kept draft was made for (same id, type, wording and options). */
export const unchangedFieldIds = (fields: readonly FormField[], kept: KeptForm): ReadonlySet<string> =>
  new Set(fields.filter(field => kept.shapes.includes(fieldShape(field))).map(field => field.id));
