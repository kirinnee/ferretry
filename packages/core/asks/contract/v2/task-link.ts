/**
 * THE MARK OF A QUESTION THAT NAMES A TASK. One function says who an open question waits on; the board's badge, its "Waits for you"
 * group and a topic's waiting count all read THIS one, never a second rule. A mark is a hint to show, never a right: no gate, no start
 * and no yes may read it (any ferret can name any task).
 *
 * - nothing (`null`): it only TELLS (its one action is Got it), so it asks nothing and is no question.
 * - `owner`: it waits for the owner now.
 * - `owner-later`: the owner put it off; it comes back by the clock.
 * - `lead`: a helper asked its lead (or it rests on its ferret's turn): the owner is not asked.
 */
export type TaskLinkMark = 'owner' | 'owner-later' | 'lead';

export const markOf = (item: {
  readonly waiting: 'owner' | 'ferret' | 'snoozed';
  readonly raisedByHelper: boolean;
  readonly told: boolean;
}): TaskLinkMark | null =>
  item.told
    ? null
    : item.raisedByHelper || item.waiting === 'ferret'
      ? 'lead'
      : item.waiting === 'snoozed'
        ? 'owner-later'
        : 'owner';

/** Whom a question is about while nobody leads its task: no ferret has this name, so it stays on the task's page and is the program's own. */
export const NOBODY_LEADS = 'nobody';

/** One (open question, task) pair: the question's id, the ferret that raised it, the task it names and its mark. */
export interface OpenTaskLink {
  readonly ask: string;
  readonly from: string | undefined;
  readonly task: string;
  readonly mark: TaskLinkMark;
}

/** A page of pairs and the pair to go on from (`null`: the end). */
export interface OpenTaskLinks {
  readonly links: readonly OpenTaskLink[];
  readonly next: { readonly id: number; readonly task: string } | null;
}
