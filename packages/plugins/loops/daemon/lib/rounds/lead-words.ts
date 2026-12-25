/**
 * THE WORDS THE LEAD IS SENT. A message typed into Claude's box that is taller than the box (about 8 rows at 80 columns) is typed and
 * never sent: the lead never reads it and the owner is shown a review that "runs for ever" (three of three in the real wishes). So
 * every message to a lead is short, whoever builds its parts: at most {@link LEAD_MESSAGE_MAX} characters INCLUDING the `<task>: `
 * the wake adds. What the lead must not miss stays (which commit, no merge without leave, tell the owner); the long reading moves to
 * `fy round show`.
 */
import { SHOWN_COMMANDS } from '../../../contract/shown-commands.ts';

/** The longest message to a lead, `<task>: ` included. */
export const LEAD_MESSAGE_MAX = 300;

/** A part of a sentence cut at a word, with an ellipsis, so one long reason cannot make the whole message tall. */
export const clip = (text: string, max: number): string => {
  const one = text.replace(/\s+/g, ' ').trim();
  if (one.length <= max) return one;
  // Always at a space: a word (an address above all) is whole or gone, never cut in the middle.
  const cut = one.slice(0, Math.max(0, max - 1));
  const at = cut.lastIndexOf(' ');
  return `${(at > 0 && one[Math.max(0, max - 1)] !== ' ' ? cut.slice(0, at) : cut).replace(/[\s.,;:]+$/, '')}…`;
};

/** The last guard, at the send: whatever a builder made, the message that is typed is never longer than the limit. */
export const forLead = (task: string, text: string): string => {
  const whole = `${task}: ${text}`;
  if (whole.length <= LEAD_MESSAGE_MAX) return whole;
  const tail = ` More: ${SHOWN_COMMANDS.roundShow(task)}`;
  return `${clip(whole, LEAD_MESSAGE_MAX - tail.length)}${tail}`;
};

/** What git said of a passed commit, read at the pass: never guessed. `undefined` is "not known" and says nothing. */
export interface Placement {
  /** The task's own branch (the task's link), when it has one. */
  readonly branch?: string | undefined;
  /** Whether a remote branch this repository has seen holds the commit (a push from another clone is not known: false says "not pushed from here"). */
  readonly pushed?: boolean | undefined;
  /** Whether the main branch holds the commit. */
  readonly mainHas?: boolean | undefined;
}

/** The longest branch name told whole; a longer one is left out, never cut (a cut name is a name that does not exist). */
const BRANCH_NAME_MAX = 60;

/**
 * Where the passed work lives, in words: its branch, whether it is pushed, and (above all) when the main branch does not have it yet. A
 * lead that is told nothing guesses (the real wish: "on the local main branch, nothing pushed", while the work lay pushed on its
 * branch). Only what is known is said; nothing known is the empty text. `named: false` leaves the branch's name out (no room for it).
 */
export const placementWords = (placement: Placement | undefined, named = true): string => {
  if (placement === undefined) return '';
  const branch =
    named && placement.branch !== undefined && placement.branch.length <= BRANCH_NAME_MAX
      ? placement.branch
      : undefined;
  const parts: string[] = [];
  if (branch !== undefined) {
    const pushed =
      placement.pushed === true ? ' (pushed)' : placement.pushed === false ? ' (not pushed from here)' : '';
    parts.push(`On branch ${branch}${pushed}.`);
  } else if (placement.pushed !== undefined) {
    parts.push(placement.pushed ? 'The commit is pushed.' : 'The commit is not pushed from here.');
  }
  if (placement.mainHas === false) parts.push('Main does not have it yet.');
  else if (placement.mainHas === true) parts.push('Main has it.');
  return parts.join(' ');
};

/** "Rounds passed": which commit, whether the task is built, where the work and the pull request are, the merge rule, how many notes wait. */
export const passWords = (input: {
  readonly task: string;
  readonly sha: string;
  readonly moved: boolean;
  readonly reason?: string;
  readonly pr: string | null;
  readonly prLinks: number;
  readonly notes: number;
  /** Where the work lives, read from git at the pass; absent says nothing. */
  readonly placed?: Placement | undefined;
  /** Whether the Topics plugin is on. Off, nobody holds a topic grant, so the rule names none. Absent: on. */
  readonly topics?: boolean;
}): string => {
  const rule =
    input.topics === false
      ? "Merge only this commit, with the owner's yes; else tell the owner."
      : "Merge only this commit, with your topic's grant or the owner's yes; else tell the owner.";
  // The Board's refusal is told in its own words first; when the message is tight it is cut shorter, then left out (the lead looks at
  // the Board for it): the pushed and main words and the pull request address are worth more than the reason.
  const headWith = (reasonMax: number): string => {
    const built = input.moved
      ? 'The task is built.'
      : reasonMax === 0
        ? 'NOT built: move it yourself.'
        : `NOT built (${clip(input.reason ?? 'the Board said no', reasonMax)}): move it yourself.`;
    return `Rounds passed for ${input.task} on ${input.sha.slice(0, 8)}. ${built}`;
  };
  const notes =
    input.notes === 0
      ? ''
      : ` ${String(input.notes)} small note${input.notes === 1 ? '' : 's'}: ${SHOWN_COMMANDS.roundShow(input.task)}`;
  const room = LEAD_MESSAGE_MAX - (input.task.length + 2);
  const where = (pr: string | null): string =>
    pr !== null
      ? ` PR: ${pr}.`
      : input.prLinks === 0
        ? ' No pull request is linked.'
        : ' Its pull request is unclear: find it.';
  const at = (named: boolean): string => {
    const words = placementWords(input.placed, named);
    return words === '' ? '' : ` ${words}`;
  };
  const pointer = `Its pull request: ${SHOWN_COMMANDS.roundShow(input.task)}.`;
  // A pull request address is NEVER cut. When the message is too tall, in this order: the notes sentence goes, then the branch's name,
  // then the Board's reason is cut and left out (the pushed and main words stay: they are what the lead must not guess); an address
  // that still does not fit is replaced by the pointer to the full reading. The last form always fits.
  const forms: readonly (readonly [named: boolean, withNotes: boolean, reasonMax: number])[] = [
    [true, true, 50],
    [true, false, 50],
    [false, false, 50],
    [false, false, 15],
    [false, false, 0],
  ];
  for (const [named, withNotes, reasonMax] of forms) {
    const text = `${headWith(reasonMax)}${at(named)}${where(input.pr)} ${rule}${withNotes ? notes : ''}`;
    if (text.length <= room) return text;
  }
  for (const reasonMax of [50, 15, 0]) {
    const placed = `${headWith(reasonMax)}${at(false)} ${pointer} ${rule}`;
    if (placed.length <= room) return placed;
  }
  return `${headWith(50)} ${pointer} ${rule}`;
};

/** The helpers that stop with a run: as many names as fit, always how to go on with one. Every name and folder is in the task's note. */
export const helpersWords = (task: string, names: readonly string[]): string => {
  const words = (shown: number): string => {
    const rest = names.length - shown;
    const who =
      shown === 0
        ? String(names.length)
        : `${names.slice(0, shown).join(', ')}${rest === 0 ? '' : ` and ${String(rest)} more`}`;
    return `The loop is over, so the helpers of its workers stop too: ${who}. Their files stay; the folders are in the notes of ${task}. To go on with one: ${SHOWN_COMMANDS.ferretResume()} (a message does not start it).`;
  };
  let shown = names.length;
  while (shown > 0 && words(shown).length > LEAD_MESSAGE_MAX - (task.length + 2)) shown -= 1;
  return words(shown);
};

/** "Rounds stopped": why, what happened to the task, and what the lead does next. */
export const tripWords = (input: {
  readonly task: string;
  readonly when: string;
  readonly text: string;
  readonly stage: string;
  readonly moved: boolean;
  readonly reason?: string;
}): string => {
  const head = `Rounds stopped ${input.when}: ${clip(input.text, 80)}.`;
  if (!input.moved)
    return `${head} ${input.task} was NOT moved to ${input.stage} (${clip(input.reason ?? 'the Board said no', 50)}): move it yourself. Nobody was asked: tell the owner what you need.`;
  if (input.stage === 'stalled')
    return `${head} ${input.task} is now stalled, held for the owner: the owner has one item (More rounds | New spec | Drop it). Do not start rounds until it is answered.`;
  return `${head} ${input.task} is now ${input.stage}: the task failed on its deadline. Nobody was asked and no item was raised: you decide (tell the owner, or write a new spec).`;
};
