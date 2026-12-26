/**
 * WHICH FILES OF A LIST STAND ON TOP (owner's wish through the lead: "money and rights first"). The order is turned round so that
 * nothing can hide: a file is placed BELOW only when every one of its sentences is KNOWN to be harmless (a short list of shapes, by
 * name) and none of them says money or a right. A sentence the card does not know stands on TOP, so a new kind of money sentence
 * can never sit under a quiet head. NOTHING is ever left out of the list, only ordered. The app reads this from the sentences it
 * already gets (the daemon's own words, no new field on the wire).
 */

/** Words of a sentence about spending or a limit that was raised. */
const MONEY =
  /\b(spend|spending|budget|cost|costs|costing|price|pays?|paid|per million|per day|a day|per month|a month|quota|raised|cap|limit|limits)\b/iu;

/** Words of a sentence that hand a right to a ferret or a program. */
const RIGHTS =
  /without (asking|confirm|approval|permission)|skip(s|ping)? (the )?(permission|approval|prompt)|bypass|any (tool|command)|all tools|run tools|full access|unrestricted|elevated|no longer (ask|require)/iu;

/** Whether one sentence of a held change raises a limit or hands out a right. */
const raisesLimitOrRight = (sentence: string): boolean => MONEY.test(sentence) || RIGHTS.test(sentence);

/** Sentences KNOWN to be harmless, by shape: a new thing that only becomes usable by name. Anything else is not on this list. */
const HARMLESS = /^(a|an) new (login|model|name|runtime|profile|skill|label|account)\b/iu;

/** Whether one sentence is known to be harmless: it has a known shape and says nothing of money or a right. */
const knownHarmless = (sentence: string): boolean => HARMLESS.test(sentence) && !raisesLimitOrRight(sentence);

/** A file goes below the top group only when EVERY sentence of it is known to be harmless; a file with no sentence stands on top. */
export const fileIsKnownHarmless = (changes: readonly string[]): boolean =>
  changes.length > 0 && changes.every(knownHarmless);

/** The sentence as a row's first line: the daemon's words, only the first letter in capitals. */
export const asSentence = (change: string): string =>
  change === '' ? change : change[0]?.toUpperCase() + change.slice(1);
