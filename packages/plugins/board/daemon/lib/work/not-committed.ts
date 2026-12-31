/**
 * WHETHER THE RESULT IS COMMITTED IS A FACT FROM GIT, never a word of the ferret (docs/board.md "A job's result reaches the owner"). A result that says nothing of
 * it reads as if the change were in. Pure: what git says, what an item says already, and what it still needs.
 */
import { type AgendaRound, COMMIT_LABEL, COMMIT_PRESS, type ItemFact } from '@ferretry/core-asks/contract/v2';
import type { RealChange } from './real-change.ts';

/** The same press on the ferret's item and on the Board's. */
export const COMMIT_IT = COMMIT_PRESS;
export const LEAVE_IT = 'leave-it';
export const NOT_COMMITTED = 'The change lies in the folder, not committed.';
/** The same after "Leave it" on the item that asked for this change too: it is not asked again. */
export const LEFT_THERE = 'The change lies in the folder, not committed: you left it there.';

const PRESSES = [
  { id: COMMIT_IT, label: COMMIT_LABEL, detail: 'Its ferret commits this change.' },
  { id: LEAVE_IT, label: 'Leave it', detail: 'The change stays in the folder as it is.' },
] as const;

/** The question itself: the last paragraph of the item that asks it. */
export const COMMIT_NEED = 'Commit it now, or leave it?';

/** The question with its presses. `need`: with more than one change it names the others, and the press says that it is for all of them. */
export const commitOffer = (need: string = COMMIT_NEED): NonNullable<ItemFact['offer']> => ({
  need,
  options: PRESSES.map(({ id, label, detail }) => ({
    label,
    detail:
      need === COMMIT_NEED
        ? detail
        : id === COMMIT_IT
          ? 'Its ferret commits this change and the others named above.'
          : 'They stay in the folder as they are.',
  })),
  why: 'Until then the change is only in the folder.',
  after: 'Commit it: its ferret commits the change and tells you. Leave it: nothing happens to it.',
});

/** The files that lie there uncommitted. A name that ends in a slash is another repository or a worktree inside the folder: its commits are its own. */
const looseFiles = (change: Extract<RealChange, { kind: 'read' }>): readonly string[] =>
  change.uncommitted.filter(path => !path.endsWith('/'));

const isLoose = (change: Extract<RealChange, { kind: 'read' }>): boolean => looseFiles(change).length > 0;

/** Whether nothing of a task lies there uncommitted any more. `undefined`: git cannot tell, or had no time. */
export const isAllCommitted = (change: RealChange): boolean | undefined =>
  change.kind === 'read' ? !isLoose(change) : undefined;

/** Whether git shows a change at all: a commit, or a file that lies there uncommitted. */
export const isChanged = (change: RealChange): boolean =>
  change.kind === 'read' && (change.commits.length > 0 || isLoose(change));

/**
 * Whether the work was there BEFORE `since` was read from: git shows a change of the task and none from then on. A change git cannot see (a worktree, a merge on
 * GitHub, a thing found out) shows none at all, which is no proof.
 */
export const isBuiltBefore = (all: RealChange, since: RealChange): boolean =>
  isChanged(all) && since.kind === 'read' && !isChanged(since);

/**
 * Whether all of the change lies in the folder uncommitted: files were written there since the task began, and no commit was made. With a commit made, a file
 * beside it may be anybody's, so nothing is said; nor when git cannot tell. `undefined`: git had no time, ask again.
 */
export const isNotCommitted = (change: RealChange): boolean | undefined =>
  change.kind === 'later'
    ? undefined
    : change.kind === 'read' &&
      isLoose(change) &&
      change.commits.length === 0 &&
      change.others.length === 0;

const SAID =
  /\buncommitted\b|\b(?:not|never|nothing|isn['’]t|wasn['’]t|hasn['’]t been)\s+(?:is\s+|was\s+|yet\s+|been\s+)*committed\b/iu;
const OFFER = /\bcommit\b/iu;

/** Whether one of an item's presses, now or in an earlier round, is about the commit. */
export const offersCommit = (labels: readonly string[]): boolean => labels.some(label => OFFER.test(label));

/** What he pressed on the round that offers the commit, when it is the last one; `{}` for any other round, and before he pressed. */
export const answeredCommit = (
  round: Pick<AgendaRound, 'action' | 'reply'> | undefined,
): { readonly answered?: 'commit' | 'left' } => {
  if (round?.action.type !== 'choice' || !offersCommit(round.action.options.map(option => option.label))) return {};
  const { choice } = round.reply?.answer ?? {};
  if (choice === undefined) return {};
  const label = round.action.options.find(option => option.id === choice)?.label ?? '';
  return { answered: OFFER.test(label) ? 'commit' : 'left' };
};

/** What an item of the ferret still needs; `undefined`: it says and offers it already. */
export const missingFact = (item: {
  readonly words: string;
  readonly gotIt: boolean;
  readonly offersCommit: boolean;
}): ItemFact | undefined => {
  if (item.offersCommit || item.words.includes(LEFT_THERE)) return undefined;
  const said = SAID.test(item.words);
  if (said && !item.gotIt) return undefined;
  return {
    ...(said ? {} : { line: NOT_COMMITTED }),
    offer: commitOffer(),
  };
};
