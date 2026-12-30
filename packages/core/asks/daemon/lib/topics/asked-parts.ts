/**
 * WHAT ONE QUESTION WANTS OF THE OWNER BESIDE A PRESS, compared with another (`standing-items.ts`): one press on "Go ahead" cannot give the opening hours, nor
 * does it say that the three steps are done. So between two that ASK, each field and each step of the one that joins must stand on the other too, with
 * every option of the field, and a form or a to-do takes no question that is none. Read by the words and the kind: the id is made up by each ferret. The same
 * in other words counts as another, so at worst the owner is asked twice, and nothing asked for is lost.
 */
import type { ItemDocument } from '../../../contract/v2/index.ts';
import { oneLine } from '../near.ts';
import type { StoredAgenda } from './service-parts.ts';

/** How many of what is missing the sentence names, and how much of each. */
const NAMED = 3;
const WORDS_PART = 60;

interface Field {
  readonly type: string;
  readonly label: string;
  readonly options?: readonly { readonly label: string }[] | undefined;
}
/** A field to fill in, or (`step`) a step to do. */
export interface AskedPart {
  readonly kind: string;
  readonly words: string;
  readonly options: readonly string[];
}

const partOf = ({ type, label, options = [] }: Field): AskedPart => ({
  kind: type,
  words: oneLine(label),
  options: options.map(option => oneLine(option.label)),
});
const stepsOf = (steps: readonly { readonly text: string }[] = []): readonly AskedPart[] =>
  steps.map(step => ({ kind: 'step', words: oneLine(step.text), options: [] }));

/** Of an item as it is stored. The answer of a to-do with several steps is stored as a form too, so the page says what it is. */
export const storedParts = ({ rounds, page }: StoredAgenda): readonly AskedPart[] => {
  if (page?.type === 'todo') return stepsOf(page.steps);
  const action = rounds.at(-1)?.action;
  return action?.type === 'form' ? action.fields.map(partOf) : [];
};

/** Of an item file that is not made yet. */
export const writtenParts = (
  item: Pick<ItemDocument, 'type' | 'steps' | 'fields' | 'sections'>,
): readonly AskedPart[] => {
  if (item.type === 'todo') return stepsOf(item.steps);
  if (item.type === 'form') return (item.fields ?? []).map(partOf);
  if (item.type !== 'long-form') return [];
  return (item.sections ?? []).flatMap(({ title, field }) =>
    field === undefined ? [] : [partOf({ ...field, label: field.label ?? title })],
  );
};

const same = (one: string, other: string): boolean => one.toLowerCase() === other.toLowerCase();
const quoted = (words: string): string =>
  `«${words.length <= WORDS_PART ? words : `${words.slice(0, WORDS_PART - 1).trimEnd()}…`}»`;
const named = (all: readonly string[]): string =>
  `${all.slice(0, NAMED).map(quoted).join(', ')}${all.length > NAMED ? ` and ${String(all.length - NAMED)} more` : ''}`;

interface Asking {
  readonly name: string;
  readonly parts: readonly AskedPart[];
}

/** Why an answer to `theirs` would not answer `mine`; `undefined`: all that `mine` wants is asked for there, or neither wants more than a press. */
export function whyItLosesAPart(mine: Asking, theirs: Asking): string | undefined {
  const there = (part: AskedPart): AskedPart | undefined =>
    theirs.parts.find(each => each.kind === part.kind && same(each.words, part.words));
  const leftOut = `, and ${theirs.name} does not, so an answer there would leave that out`;
  const lost = mine.parts.filter(part => there(part) === undefined);
  if (lost.length > 0)
    return `${mine.name} asks the owner to ${lost[0]?.kind === 'step' ? 'do' : 'fill in'} ${named(lost.map(part => part.words))}${leftOut}`;
  for (const part of mine.parts) {
    const offered = there(part)?.options ?? [];
    const missing = part.options.filter(option => !offered.some(each => same(each, option)));
    if (missing.length > 0) return `${mine.name} offers ${named(missing)} for ${quoted(part.words)}${leftOut}`;
  }
  const [other] = theirs.parts;
  if (mine.parts.length > 0 || other === undefined) return undefined;
  return `${theirs.name} is ${other.kind === 'step' ? 'a list of steps to do' : 'a form to fill in'} and ${mine.name} asks something else, so an answer there would not answer it`;
}
