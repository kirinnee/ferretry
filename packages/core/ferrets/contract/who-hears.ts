/**
 * Who hears of a change: ONE ferret, once. Every line that is news of a task, a topic or an item asks this and nothing else.
 *
 * The rule (the owner's): the ferret the thing belongs to when it is interactive; else up its leads, nearest first, to the first
 * INTERACTIVE one; none: the nearest lead that is still there; none: nobody, and the news stands on the card. It never walks on
 * after the first answer: no second road after a quiet ten minutes.
 *
 * This file stands apart from the contract's index on purpose: it is a rule for the daemon's own lines, not a shape any page
 * reads, so naming it in the index would change what open pages are told to load.
 */

/** What the rule needs to know of one ferret; `undefined` from a reader is a ferret that does not exist (nobody to tell). */
export interface HearerFacts {
  /** The ferret that started it. */
  readonly parent?: string;
  /** `interactive` is a person's own; anything else is automatic. */
  readonly mode?: 'auto' | 'interactive';
  /** Ended for good: never a hearer. */
  readonly ended?: boolean;
}

export type HearerReader = (ferret: string) => Promise<HearerFacts | undefined>;

export type Hearing =
  | { readonly hearer: string; readonly because: 'owner-ferret' | 'interactive-above' | 'nearest-lead' }
  | { readonly hearer: undefined; readonly because: 'nobody' };

/** Deeper than any real Pack tree: a damaged chain can never walk for ever. */
const MAX_DEPTH = 64;

/**
 * The ONE hearer for news about something that belongs to `ferret`.
 * A reader that throws is not "nobody": the error goes to the caller, who decides (a send is retried, not dropped).
 */
export const whoHears = async (ferret: string, read: HearerReader): Promise<Hearing> => {
  const seen = new Set<string>();
  let nearest: string | undefined;
  let current: string | undefined = ferret;
  for (let depth = 0; current !== undefined && depth < MAX_DEPTH && !seen.has(current); depth += 1) {
    seen.add(current);
    const facts: HearerFacts | undefined = await read(current);
    const here = facts !== undefined && facts.ended !== true;
    if (here && facts.mode === 'interactive')
      return { hearer: current, because: depth === 0 ? 'owner-ferret' : 'interactive-above' };
    // "Its lead": the nearest ferret ABOVE that is still there (the ferret itself is not its own lead).
    if (here && depth > 0 && nearest === undefined) nearest = current;
    current = facts?.parent;
  }
  // No interactive one anywhere: the nearest lead still there. A ferret with no lead is nobody's to tell
  // but its own: an automatic ferret that owns the thing hears nothing, and the news stands on the card.
  return nearest === undefined
    ? { hearer: undefined, because: 'nobody' }
    : { hearer: nearest, because: 'nearest-lead' };
};
