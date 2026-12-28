import type { Longer } from './grants.ts';
import type { ActKind } from './kinds.ts';

/** The buttons of the question, as the person reads them. What is pressed is what is stored: each label is the whole sentence. */
export const TOOL_ONCE = 'Allow once';
export const TOOL_NO = 'No';
/** The one button that opens "for whom, then how long" in place (the agenda page folds the options of a group behind it). */
export const TOOL_LONGER_GROUP = 'Allow for longer';

export type Whom = 'ferret' | 'project';
const WHOM_WORDS: Readonly<Record<Whom, string>> = { ferret: 'this ferret', project: 'this project' };

/** How long a yes may last, in the order the page shows them: counts, then times. `today` ends at the computer's own next midnight. */
const HOWS = [
  { id: 'times-3', words: '3 times', times: 3 },
  { id: 'times-10', words: '10 times', times: 10 },
  { id: 'times-50', words: '50 times', times: 50 },
  { id: 'min-15', words: '15 minutes', ms: 15 * 60_000 },
  { id: 'hour-1', words: '1 hour', ms: 60 * 60_000 },
  { id: 'today', words: 'today, until midnight', today: true as const },
] as const;

/** One long button: the sentence on it, the two short words the page picks by, and what pressing it means. */
export interface LongerChoice {
  readonly label: string;
  readonly group: typeof TOOL_LONGER_GROUP;
  readonly pick: readonly [string, string];
  readonly whom: Whom;
  readonly how: (typeof HOWS)[number]['id'];
}

const WHAT_WORDS: Readonly<Partial<Record<ActKind, string>>> = { look: 'looks', change: 'changes' };

/** `https://prod.example:6443/garden` → `garden (prod.example:6443)`, cut to what a button can hold. */
export function targetWords(target: string): string {
  const slash = target.lastIndexOf('/');
  const cluster = (slash === -1 ? target : target.slice(0, slash)).replace(/^[a-z]+:\/\//iu, '');
  const where = slash === -1 ? '' : target.slice(slash + 1);
  const place = where === '(cluster-wide)' ? 'the whole cluster' : where;
  const text = place === '' ? cluster : `${place} (${cluster})`;
  return text.length > 44 ? `${text.slice(0, 20)}…${text.slice(-23)}` : text;
}

/** The long buttons for one question: every whom × every how, each saying the whole sentence. `undefined` when the kind may not last. */
export function longerChoices(program: string, kind: ActKind, target: string): readonly LongerChoice[] | undefined {
  const what = WHAT_WORDS[kind];
  if (what === undefined) return undefined;
  return (['ferret', 'project'] as const).flatMap(whom =>
    HOWS.map(how => ({
      label: `Allow ${program} ${what} on ${targetWords(target)} for ${how.words}, ${WHOM_WORDS[whom]}`,
      group: TOOL_LONGER_GROUP,
      pick: [WHOM_WORDS[whom], how.words] as const,
      whom,
      how: how.id,
    })),
  );
}

/**
 * What a long button pressed at `at` lasts: a count, or a time counted from the press (`today` ends at `midnight(at)`, the computer's own).
 * `undefined` for a label that is none of this question's long buttons: a press that is not one of ours counts for nothing.
 */
export function longerOf(
  label: string,
  choices: readonly LongerChoice[],
  at: number,
  midnight: (ms: number) => number,
): { readonly whom: Whom; readonly longer: Longer } | undefined {
  const choice = choices.find(each => each.label === label);
  const how = HOWS.find(each => each.id === choice?.how);
  if (choice === undefined || how === undefined) return undefined;
  if ('times' in how) return { whom: choice.whom, longer: { times: how.times } };
  if ('ms' in how) return { whom: choice.whom, longer: { until: at + how.ms } };
  return { whom: choice.whom, longer: { until: midnight(at) } };
}
