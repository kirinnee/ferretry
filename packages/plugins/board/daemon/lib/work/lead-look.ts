/**
 * A LEAD LOOKS AT ITS HELPER'S WORK where no review can run: the rules and the words (docs/board.md "A lead looks at its helper's
 * work"; the service is `lead-look-service.ts`). Pure and total.
 */
import { formatTaskRef, type Task } from '../../../contract/index.ts';
import { textNeverSmall } from './his-press.ts';
import { plural, type RealChange, shortSha } from './real-change.ts';
import { NO_ROUNDS_REASON, type NoRoundsWhy } from './review-gate.ts';

/** The one reason that is left to a lead. Without git nobody sees what changed or takes it back, and with no plan nobody said what it should be. */
const LEFT_TO_A_LEAD: NoRoundsWhy = 'one-runtime';

/**
 * Why this task is not left to a lead, in a sentence for the owner ('' = the item says it already); `undefined` when it is. By what its
 * triage and its plan SAY of sign-in, money, stored data and going live; what was built is the lead's to see, so git must be able to show it.
 */
export const forTheOwner = (task: Pick<Task, 'work'>, why: NoRoundsWhy, change: RealChange): string | undefined => {
  if (why !== LEFT_TO_A_LEAD) return '';
  if (change.kind !== 'read') return 'What it changed cannot be read, so its lead cannot look at it either.';
  if (change.commits.length === 0 && change.uncommitted.length === 0)
    return 'Git shows no change of this task in its folder.';
  const { triage, spec } = task.work;
  if (triage === undefined) return 'Nobody triaged it, so its risk is not known.';
  if (triage.risk.tags.length > 0 || triage.risk.level === 'high') return 'Its triage says that it is risky.';
  if (spec?.approved === undefined || spec.markdown === undefined) return 'Its plan has no yes.';
  return textNeverSmall(spec.markdown)
    ? 'Its plan speaks of sign-in, money, stored data, going live, or what runs on your computer.'
    : undefined;
};

const list = (names: readonly string[]): string =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`;

export const nobodyAbove = (names: readonly string[]): string =>
  names.length === 0
    ? 'It has no lead above it that may answer.'
    : `Nobody above it can answer: ${list(names)} ${names.length === 1 ? 'has' : 'have'} ended.`;

/** The commit a look is about; `undefined`: nothing is committed. */
export const newestOf = (change: RealChange): string | undefined => {
  const newest = change.kind === 'read' ? change.commits.at(-1) : undefined;
  return newest === undefined ? undefined : shortSha(newest);
};

/** The opening of the reason in the task's history: by it a look is told from a review, there and in {@link wasLookedAt}. */
const LOOKED = 'looked at by its lead, not reviewed';
const MAX_SAID = 300;
export const lookedReason = (name: string, change: RealChange, why: NoRoundsWhy, words: string | undefined): string => {
  const at = newestOf(change);
  const saw = words?.trim().slice(0, MAX_SAID) ?? '';
  return `${LOOKED} (${NO_ROUNDS_REASON[why]})${at === undefined ? '' : `, at ${at}`}${saw === '' ? '' : `. ${name} says: ${saw}`}`;
};

/** Whether the task was built on its lead's look alone. */
export const wasLookedAt = (task: Pick<Task, 'history'>): boolean => {
  const built = task.history.findLast(event => event.type === 'staged' && event.to === 'built');
  return built?.type === 'staged' && built.reason?.startsWith(LOOKED) === true;
};

/** The line on the task that says who is asked, and about which commit. After a restart the Board's clock finds in it whom to look after. */
const ASKED = 'no review can run here, so its lead is asked to look at it: ';
export const askedNote = (name: string, at: string | undefined): string =>
  `${ASKED}${name}${at === undefined ? '' : `, at ${at}`}`;
export const askedOf = (
  task: Pick<Task, 'history'>,
): { readonly name: string; readonly at: string | undefined } | undefined => {
  const since = task.history.slice(task.history.findLastIndex(event => event.type === 'staged') + 1);
  const last = since.findLast(
    event => event.type === 'note' && event.actor.kind === 'daemon' && event.text.startsWith(ASKED),
  );
  if (last?.type !== 'note') return undefined;
  const [, name = '', at] = /^(.*?)(?:, at ([0-9a-f]{10}))?$/su.exec(last.text.slice(ASKED.length)) ?? [];
  return { name, at };
};

/** What a lead reads whose word came after newer work than it was asked about. */
export const newerWords = (task: Task, now: string | undefined): string =>
  `the commits of ${formatTaskRef(task)} changed after you were asked, so nothing was moved: look at ${now === undefined ? 'its folder as it is now' : `it as it is now, at ${now}`}, then say it again`;

/** A lead that saw one of the four in what was built passes it on with these words before its reason. */
const PASS_ON = /^\s*for the owner\s*:\s*/iu;
export const passedOn = (reason: string | undefined): string | undefined =>
  reason !== undefined && PASS_ON.test(reason) ? reason.replace(PASS_ON, '').trim().slice(0, MAX_SAID) : undefined;

/** What the lead reads: what git says, never what its helper says about it. */
export const lookWords = (task: Task, change: RealChange, why: NoRoundsWhy): string => {
  const at = newestOf(change);
  const lines = change.kind === 'read' ? change.files.reduce((sum, file) => sum + file.lines, 0) : 0;
  const size =
    change.kind === 'read' && change.files.length > 0
      ? [
          `It changed ${plural(lines, 'line')} in ${plural(change.files.length, 'file')}${at === undefined ? '' : `, newest commit ${at}`}.`,
        ]
      : [];
  const found = change.kind === 'read' ? change.commits : [];
  const lost = task.links.commits.filter(commit => !found.some(sha => sha.startsWith(commit))).length;
  const beside =
    change.kind === 'read'
      ? [
          ...(lost === 0
            ? []
            : [
                `${plural(lost, 'commit')} linked to it ${lost === 1 ? 'is' : 'are'} not in its folder: ask its ferret where.`,
              ]),
          ...(change.uncommitted.length === 0
            ? []
            : [
                `${plural(change.uncommitted.length, 'more changed file')} in its folder ${change.uncommitted.length === 1 ? 'is' : 'are'} in no commit.`,
              ]),
          ...(change.others.length === 0
            ? []
            : [
                `${plural(change.others.length, 'other commit')} made there meanwhile ${change.others.length === 1 ? 'is' : 'are'} not linked to it.`,
              ]),
        ]
      : [];
  // The bare id: an `&` in a shell command would send it to the background.
  const say = `fy task stage ${task.id} built --reason`;
  return [
    `Look at ${formatTaskRef(task)} yourself: its ferret says it is built, and no review can run here (${NO_ROUNDS_REASON[why]}).`,
    ...size,
    ...beside,
    `Read the difference. Right: \`${say} "<what you looked at>"\`; it is kept as looked at by its lead, not as reviewed.`,
    `It touches sign-in, money, stored data or going live: \`${say} "for the owner: <what it touches>"\`, and the owner gets the item.`,
    'Not right: write its ferret what to change. Raise no item yourself.',
  ].join(' ');
};

/** What its ferret reads: it has nothing more to do. */
export const leadLooksWords = (task: Task, name: string): string =>
  `nobody else has looked at ${formatTaskRef(task)} yet and no review can run here: its lead ${name} is asked to look at it and says built. Raise no item`;

/** The line in the owner's item about the task he knows; '' when no part of it was left to a lead. */
export const lookedLine = (count: number): string =>
  count === 0
    ? ''
    : `${plural(count, 'task')} under it ${count === 1 ? 'was' : 'were'} looked at by ${count === 1 ? 'its' : 'their'} lead only, not reviewed.`;
