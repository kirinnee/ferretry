/**
 * THE WORDS ABOUT A FIND-OUT'S `Bound` SECTION, in one place: the template hint and the approval sentence say the same form, so
 * neither can drift from the reader (`specBoundCap` in `spec-facts.ts`, which reads the section scanner's own line classification: the ONE reader of the section, shared by the approval input, a write and a supersede).
 *
 * The form is STRICT. A find-out runs without a yes only when its `## Bound` section is nothing but labelled lines: one
 * `Time: <number> <minutes|hours>` (required) and, optionally, one `Money: <amount>` or `Money: none`. Anything else in the
 * section (prose, a bullet, a second `Time` line, "as long as needed") is NOT BOUNDED, so the lead is asked. Nothing reads the
 * words around a number, because every wording that tried to (rounds 1 to 3 of review) failed on the next sentence.
 */

/** One example of a section in the strict form, as a spec writes it. */
const BOUND_EXAMPLE = 'Time: 20 minutes\nMoney: none';

/** What the template tells a ferret to write under `## Bound`. */
export const BOUND_HINT = `Write only labelled lines, one per label, and no other words: \`Time: <number> <minutes|hours>\` (required) and optionally \`Money: <amount>\` (such as 5 USD) or \`Money: none\`. Anything else, prose included, is not a bound and asks the lead. Crossing the bound needs the owner. Example:\n${BOUND_EXAMPLE}`;

/** What the lead reads when a find-out's `Bound` section is not in the strict form. */
export const BOUND_NOT_STRICT_SENTENCE =
  'a find-out whose Bound section is not in the Time: … form (only `Time: <number> <minutes|hours>` and an optional `Money: <amount>` or `Money: none`, one line each) is not inside a bound, so it asks you';
