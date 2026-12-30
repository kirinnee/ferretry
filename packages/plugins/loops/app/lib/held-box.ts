/**
 * THE WORDS OF A STOPPED LOOP'S CHOICE ARE THE MESSAGE BOX (the owner, 2026-12-29: "pressing any options should include the composer text"):
 * the card has no field of its own. What stands in the box of the item's page goes with the choice that is pressed, and leaves the box only
 * after the machine said yes. What the choice cannot carry is said BEFORE the press, and nothing typed is ever lost by a refusal.
 */
import { composerQuoteTarget, daemonFerretScope } from '@ferretry/app';
import { MAX_HOLD_WORDS } from './hold-request.ts';

/** Whose box it is: the machine, the ferret that raised the item, and the item (its own page's box). */
export interface HeldWhere {
  readonly daemon: string;
  readonly ferret: string;
  readonly ask: string;
}

/** The part of a mounted message box the card reads and empties. */
export type HeldBox = Pick<
  NonNullable<ReturnType<typeof composerQuoteTarget>>,
  'draft' | 'replaceDraft' | 'holdsMore' | 'unseen'
>;

/** The message box of the item's page, or `null` where none is mounted. */
export const heldBoxOf = (where: HeldWhere | undefined): HeldBox | null =>
  where === undefined
    ? null
    : composerQuoteTarget(daemonFerretScope({ daemonId: where.daemon }, where.ferret, where.ask));

const NO_FILES =
  'This choice takes no file and no place. Take it out of the message box, or send it as a message first.';

/** What stands in the box as words, and why they cannot go with a choice now (one sentence), or nothing when they can. */
export interface HeldWords {
  readonly words: string;
  readonly holds: string | undefined;
}

/**
 * Reads the box. Words alone go; a file or a place in the box cannot (only a message carries it), words over the limit cannot, and a box
 * that is out of sight while another has its place on the screen says so, so nothing leaves it that the person does not see. Nothing is cut.
 */
export const heldWordsOf = (box: HeldBox | null): HeldWords => {
  const words = box?.draft().trim() ?? '';
  const unseen = box?.unseen?.();
  if (unseen !== undefined) return { words, holds: unseen };
  if (box?.holdsMore?.() === true) return { words, holds: NO_FILES };
  if (words.length > MAX_HOLD_WORDS)
    return {
      words,
      holds: `That is ${String(words.length - MAX_HOLD_WORDS)} characters too long for this choice. Make it shorter, or send it as a message first.`,
    };
  return { words, holds: undefined };
};

/** The choice arrived with these words: they leave the box, unless something else was typed meanwhile. */
export const emptyHeldBox = (box: HeldBox | null, said: string): void => {
  if (box === null || said === '' || box.draft().trim() !== said) return;
  box.replaceDraft('', { focus: false });
};
