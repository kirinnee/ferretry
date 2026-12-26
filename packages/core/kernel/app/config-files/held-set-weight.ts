/**
 * WHICH FILES OF A LIST STAND ON TOP (owner's wish through the lead: "money and rights first"): a file whose sentences raise a
 * limit, spend more or hand out a right. The app reads it from the sentences it already gets (the daemon's own words, no new field
 * on the wire), so a sentence it cannot place stays under "Other changes": NOTHING is ever left out of the list, only ordered.
 * A declared GAP: a sentence worded in a way these patterns do not know is placed under "Other changes" even when it touches money.
 */

/** Words of a sentence about spending or a limit that was raised. */
const MONEY =
  /\b(spend|spending|budget|cost|costs|costing|price|pays?|paid|per million|per day|a day|per month|a month|quota|raised|cap|limit|limits)\b/iu;

/** Words of a sentence that hand a right to a ferret or a program. */
const RIGHTS =
  /without (asking|confirm|approval|permission)|skip(s|ping)? (the )?(permission|approval|prompt)|bypass|any (tool|command)|all tools|run tools|full access|unrestricted|elevated|no longer (ask|require)/iu;

/** Whether one sentence of a held change raises a limit or hands out a right. */
export const raisesLimitOrRight = (sentence: string): boolean => MONEY.test(sentence) || RIGHTS.test(sentence);

/** Whether any sentence of a file does. */
export const fileRaisesLimitOrRight = (changes: readonly string[]): boolean => changes.some(raisesLimitOrRight);

/** The sentence as a row's first line: the daemon's words, only the first letter in capitals. */
export const asSentence = (change: string): string =>
  change === '' ? change : change[0]?.toUpperCase() + change.slice(1);
