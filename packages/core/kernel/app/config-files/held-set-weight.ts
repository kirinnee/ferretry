/**
 * WHICH FILES OF A LIST STAND BELOW THE REST. The order is turned round so that nothing can hide: every file stands on TOP (under
 * "Raises a limit or a right") unless EVERY sentence of it is KNOWN to be harmless, and the known-harmless go below under "Also
 * needs your yes". NOTHING is ever left out of the list, only ordered. The app reads this from the sentences it already gets (the
 * daemon's own words, no new field on the wire).
 *
 * Three rules so it holds (reviewer's, 2026-12-26):
 *  1. A sentence is known harmless by its WHOLE form, start to end, never by a word in it: a name or an address a ferret chose
 *     stands inside many sentences.
 *  2. A file goes below only when every sentence of it is known harmless; one unknown puts it on top, and so does a removal.
 *  3. A form is harmless only when it costs nothing by itself: no number, price, proxy, secret or address, no login by a key paid
 *     per use.
 * The list of forms is EMPTY today, on purpose: the daemon's real loosening sentences (a login that may move on its own, a key sent
 * somewhere new, a runtime taken away, a limit raised) all open something. A form is added only with the words the daemon really
 * writes and a row that holds them.
 */

/** The whole-sentence forms known to be harmless: each a pattern anchored at both ends. None today. */
export const HARMLESS_FORMS: readonly RegExp[] = [];

/** A file goes below the top group only when it is not a removal and EVERY sentence of it is, whole, a known harmless form. */
export const fileIsKnownHarmless = (
  changes: readonly string[],
  removal: boolean | undefined,
  forms: readonly RegExp[] = HARMLESS_FORMS,
): boolean => removal !== true && changes.length > 0 && changes.every(change => forms.some(form => form.test(change)));

/** The sentence as a row's first line: the daemon's words, only the first letter in capitals. */
export const asSentence = (change: string): string =>
  change === '' ? change : change[0]?.toUpperCase() + change.slice(1);
