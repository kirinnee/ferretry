/**
 * WHETHER A PLAN IS ABOUT ONE OF THE OWNER'S FOUR (sign-in, money, deleting, going live), read where the lead could say yes to it (docs/board.md
 * "Who says yes to a plan"). The words are `never-small.ts`; this module says WHOSE words are read: the title, the owner's ask, what they wrote beside
 * their "Build it", and the plan's or the design's own text. A tag its ferret forgot saves nobody a yes. In doubt whether it is one of the four it is
 * one: a needless question costs the owner a press.
 *
 * Free are only the few sentences that say outright that something is left alone. Nothing else of a plan is taken out before it is read, but for the parts
 * that say what is NOT done, how it is checked and how to go back.
 */
import { FITS_SECTION, specWithout, type Task, withAdded } from '../../../contract/index.ts';
import { type Held, type NeverTiny, neverTinyBeside } from './never-small.ts';
import { neverTiny, takesAway } from './never-tiny.ts';

/** The parts of a plan that say nothing of what will be done. */
const NOT_DONE: ReadonlySet<string> = new Set(
  ['Not doing', 'Built check', 'Proven check', 'Rollback', 'Abort if', 'Repos', FITS_SECTION].map(name =>
    name.toLowerCase(),
  ),
);

const THING =
  '(?:the |any |of the |your |stored |old |user )*(?:sign-?in|log-?in|passwords?|accounts?|payments?|prices?|money|billing|costs?|data|entries|records|rows|files|notes|users?|history|deploy(?:ment)?|production|live site)';
const THINGS = `${THING}(?:(?:,| or| and|, or|, and) (?:no )?${THING}){0,5}`;
/** "No data is deleted", "does not touch payments", "the sign-in stays as it is": a whole sentence that leaves it alone. */
const LEFT_ALONE: readonly RegExp[] = [
  /(?<=^|[.;:!?\n])[ \t]*(?:[-*•][ \t]+)?(?:nothing|no (?:data|entries|entry|rows?|records?|files?|notes?|users?|accounts?|money)) (?:is|are|gets?|will be|has to be) (?:deleted|removed|erased|lost|paid|charged|bought|published|deployed)(?: or (?:deleted|removed|erased|lost|paid|charged|bought|published|deployed))?[ \t]*(?=[.;!?\n]|$)/giu,
  new RegExp(
    `(?<=^|[.;:!?\\n])[ \\t]*(?:[-*•][ \\t]+)?(?:it |this |the (?:plan|change|work) )?(?:does not|doesn't|will not|won't|never) (?:touch|change|affect)(?:es)? ${THINGS}[ \\t]*(?=[.;!?\\n]|$)`,
    'giu',
  ),
  new RegExp(
    `(?<=^|[.;:!?\\n])[ \\t]*(?:[-*•][ \\t]+)?${THINGS} (?:stays?|is|are|remains?) (?:as (?:it is|they are|before)|untouched|unchanged|not touched|not changed|left alone)[ \\t]*(?=[.;!?\\n]|$)`,
    'giu',
  ),
  new RegExp(`(?<=^|[.;:!?\\n])[ \\t]*(?:[-*•][ \\t]+)?no ${THINGS}[ \\t]*(?=[.;!?\\n]|$)`, 'giu'),
];
/** Files of the code itself: taking one out is how code is changed, and nothing anybody kept is gone. */
const CODE_FILES = /\b(?:source|test|style|css|script|code|type|component|fixture|unused|dead|generated)s? files?\b/giu;

/** How a plan says buying and going live, where a wish would ask for it: "we buy the domain", "it is published on the site". */
const PLAN_ONLY: readonly { readonly what: NeverTiny; readonly deed: RegExp }[] = [
  { what: 'money', deed: /\b(?:buy|buys|buying|purchas(?:e|es|ed|ing)|rent|rents) (?:the|a|an|one|two|more|new)\b/iu },
  {
    what: 'going live',
    deed: /\bpublish(?:es|ed|ing)? (?:it|this|on|to|the (?:[\w-]+ )?(?:site|page|app|package|post|version))\b/iu,
  },
];

/**
 * Which of the four a plan is read for. What stops the harm of an emergency may turn a sign-in or a release off or back without a yes, and never deletes or
 * spends without one.
 */
export const heldFor = (work: Task['work']): Held =>
  work.origin?.kind === 'mitigation' ? what => what === 'deleting something' || what === 'money' : () => true;

/** What a text that says what will be done does about one of the four, with the words that say it. */
export const fourInText = (
  text: string,
  held: Held = () => true,
): { readonly what: NeverTiny; readonly words: string } | undefined => {
  const said = LEFT_ALONE.reduce((left, free) => left.replace(free, ' '), text).replace(CODE_FILES, 'code');
  const found = neverTinyBeside(said, held) ?? takesAway(said);
  if (found !== undefined) return found;
  for (const { what, deed } of PLAN_ONLY) {
    const words = held(what) ? deed.exec(said)?.[0] : undefined;
    if (words !== undefined) return { what, words };
  }
  return undefined;
};

/** How a step is taken back: "Undo: delete the copy" is no deleting that anybody planned. */
const UNDO = /\b(?:undo|roll ?back)[ \t]*:[^\n.;]*/giu;

/**
 * What plugins add to a plan (their rows under "Where it stands", or the old "Also in this plan") are no plan of the ferret's and are taken out by the
 * one function that writes them, under both names; a ferret's own prose under the same heading stays and is read like any other part.
 */
export const fourInPlan = (markdown: string, held?: Held): ReturnType<typeof fourInText> =>
  fourInText(specWithout(withAdded(markdown, []), NOT_DONE).replace(UNDO, ''), held);

/** What the task itself, or the plan in hand, is about. `beside`: the owner's words beside their press, already looked up. */
export const fourOf = (
  task: Task & { readonly beside?: string | undefined },
  plan: string | undefined = task.work.spec?.markdown,
): ReturnType<typeof fourInText> => neverTiny(task) ?? (plan === undefined ? undefined : fourInPlan(plan));
