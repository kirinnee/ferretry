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
/** `text`: the words of the message box; `fromBefore`: the fields an earlier round filled in and he did not touch now. */
export type FormReply = {
  readonly type: 'form';
  readonly values: FormValues;
  readonly text?: string;
  readonly fromBefore?: readonly string[];
};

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
export const formReply = (
  fields: readonly FormField[],
  draft: FormDraft,
  before: readonly string[] = [],
): FormReply => {
  const values: Record<string, string | readonly string[]> = {};
  for (const field of fields) {
    const answer = answerOf(field, draft);
    if (answer !== undefined) values[field.id] = answer;
  }
  const fromBefore = before.filter(id => Object.hasOwn(values, id));
  return { type: 'form', values, ...(fromBefore.length === 0 ? {} : { fromBefore }) };
};

/** The fields filled in from before that he still has not touched: a changed one is his answer of now. */
export const untouched = (before: readonly string[], was: FormDraft, now: FormDraft): readonly string[] =>
  before.filter(id => Object.hasOwn(now, id) && now[id] === was[id]);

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
export const fieldShape = (field: FormField): string =>
  JSON.stringify([
    field.id,
    field.type,
    field.label,
    field.name ?? null,
    field.type === 'yesno' ? YES_NO : (field.options ?? []).map(option => [option.label, option.description ?? null]),
  ]);

/** What was typed or picked for a question that was then reworded or taken out: kept beside the draft, never filled in by itself, never sent. */
export interface LeftWords {
  /** The id of the field it was typed for (it may be gone, or still there under a new wording). */
  readonly id: string;
  /** The question as it was when he answered it. */
  readonly question: string;
  /** What he typed, or the picks by their label. */
  readonly answer: string;
  /** It was a pick, not typed words: it means nothing without its question. */
  readonly picked?: true;
}

/** The draft with the round it was made for, so a rewritten round can be told from the same one. */
export interface KeptForm {
  readonly shapes: readonly string[];
  readonly draft: FormDraft;
  /** Optional: an entry written before this existed has none, and an older app reads an entry with it as it always did. */
  readonly left?: readonly LeftWords[];
  /** The fields an earlier round (or an earlier wording) filled in and he has not touched since. */
  readonly before?: readonly string[];
}

export const keepForm = (
  fields: readonly FormField[],
  draft: FormDraft,
  left: readonly LeftWords[] = [],
  before: readonly string[] = [],
): string => {
  const still = before.filter(id => Object.hasOwn(draft, id));
  return JSON.stringify({
    shapes: fields.map(fieldShape),
    draft,
    ...(left.length === 0 ? {} : { left }),
    ...(still.length === 0 ? {} : { before: still }),
  } satisfies KeptForm);
};

const isDraft = (value: unknown): value is FormDraft =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  Object.values(value).every(
    each => typeof each === 'string' || (Array.isArray(each) && each.every(item => typeof item === 'string')),
  );

const isLeft = (value: unknown): value is readonly LeftWords[] =>
  Array.isArray(value) &&
  value.every(
    each =>
      typeof each === 'object' &&
      each !== null &&
      typeof (each as LeftWords).id === 'string' &&
      typeof (each as LeftWords).question === 'string' &&
      typeof (each as LeftWords).answer === 'string' &&
      (each as LeftWords).answer !== '',
  );

/**
 * AN UNDO OF A REMOVE puts back ONLY the words that were taken away, into the kept form as it stands NOW: what he typed or picked since is
 * untouched, and the same words are never added twice. (Writing back the entry as it was at the press would wipe the newer answer.)
 */
export const withLeftBack = (fields: readonly FormField[], rawForm: string, back: readonly LeftWords[]): string => {
  const kept = readKept(rawForm);
  const left = kept?.left ?? [];
  const add = back.filter(
    each => !left.some(had => had.id === each.id && had.question === each.question && had.answer === each.answer),
  );
  return keepForm(fields, kept?.draft ?? {}, [...left, ...add], kept?.before);
};

/** Reads what {@link keepForm} wrote; nothing (not an error) when it is empty or not that. */
export const readKept = (text: string): KeptForm | undefined => {
  if (text === '') return undefined;
  try {
    const body = JSON.parse(text) as Partial<KeptForm> | null;
    if (body === null || !Array.isArray(body.shapes) || !body.shapes.every(each => typeof each === 'string'))
      return undefined;
    if (!isDraft(body.draft)) return undefined;
    const left = isLeft(body.left) ? body.left : [];
    const before = Array.isArray(body.before) ? body.before.filter(each => typeof each === 'string') : [];
    return {
      shapes: body.shapes,
      draft: body.draft,
      ...(left.length === 0 ? {} : { left }),
      ...(before.length === 0 ? {} : { before }),
    };
  } catch {
    return undefined;
  }
};

export interface Restored {
  readonly draft: FormDraft;
  /** Words left behind by a reworded or removed question, newest first (this change's first, then the ones kept before). */
  readonly left: readonly LeftWords[];
  /** The fields that hold what he had typed before the question's words (or the round) changed. */
  readonly before: readonly string[];
  /** The form is not the one the draft was made for, and the owner had answered something. Said once. */
  readonly changed: boolean;
}

/**
 * The draft to start from. The same form gives back every answer; a rewritten one keeps the answers of fields whose id, type and options are
 * the same as they were, and every TEXT whose field is still a text: his words stay under a reworded question, marked "from before".
 */
export const restoreDraft = (fields: readonly FormField[], kept: KeptForm | undefined): Restored => {
  if (kept === undefined) return { draft: {}, left: [], before: [], changed: false };
  const before = new Set(kept.shapes);
  const now = fields.map(fieldShape);
  const same = kept.shapes.length === now.length && now.every((shape, at) => shape === kept.shapes[at]);
  if (same) return { draft: kept.draft, left: kept.left ?? [], before: kept.before ?? [], changed: false };
  const draft: Record<string, string | readonly string[]> = {};
  const stayed = new Set<string>();
  const texts = new Set(typesOf(kept.shapes).flatMap(([id, type]) => (type === 'text' ? [id] : [])));
  const reworded: string[] = [];
  for (const field of fields) {
    const unchanged = before.has(fieldShape(field));
    const isText = field.type === 'text' && texts.has(field.id);
    const answer = unchanged || isText ? answerOf(field, kept.draft) : undefined;
    if (answer !== undefined && !unchanged) reworded.push(field.id);
    if (answer !== undefined) {
      draft[field.id] = answer;
      stayed.add(field.id);
    }
  }
  // Nothing typed or picked is erased by a change from the other side: what did not stay goes beside the draft, with its OLD question.
  const had = new Set(kept.left ?? []);
  const fresh = keptQuestions(kept)
    .filter(each => !stayed.has(each.id))
    .filter(
      each => ![...had].some(old => old.id === each.id && old.question === each.question && old.answer === each.answer),
    );
  return {
    draft,
    left: [...fresh, ...(kept.left ?? [])],
    before: [...new Set([...(kept.before ?? []).filter(id => stayed.has(id)), ...reworded])],
    changed: Object.keys(kept.draft).length > 0,
  };
};

/** The id and the kind of every question a kept form was made for. */
const typesOf = (shapes: readonly string[]): readonly (readonly [string, string])[] =>
  shapes.flatMap(shape => {
    try {
      const [id, type] = JSON.parse(shape) as [unknown, unknown];
      return typeof id === 'string' && typeof type === 'string' ? [[id, type] as const] : [];
    } catch {
      return [];
    }
  });

/** What a kept draft holds, question by question, with each question as it was WHEN he answered it (its label is in the kept shape). */
export const keptQuestions = (kept: KeptForm): readonly LeftWords[] => {
  const out: LeftWords[] = [];
  for (const shape of kept.shapes) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(shape);
    } catch {
      continue;
    }
    if (!Array.isArray(parsed) || typeof parsed[0] !== 'string' || typeof parsed[2] !== 'string') continue;
    const [id, type, label] = parsed as [string, unknown, string];
    if (!Object.hasOwn(kept.draft, id)) continue;
    const value = kept.draft[id];
    const answer = (typeof value === 'string' ? value : (value ?? []).join(', ')).trim();
    if (answer !== '') out.push({ id, question: label, answer, ...(type === 'text' ? {} : { picked: true as const }) });
  }
  return out;
};

/** The ids of the fields that are STILL the question the kept draft was made for (same id, type, wording and options). */
export const unchangedFieldIds = (fields: readonly FormField[], kept: KeptForm): ReadonlySet<string> =>
  new Set(fields.filter(field => kept.shapes.includes(fieldShape(field))).map(field => field.id));
