/**
 * The two words of the fits section that the spec table and the fits reader both spell: a leaf file, so `spec.ts` (the table) and
 * `fits.ts` (the reader, which reads sections through `spec.ts`) never import each other in a loop.
 */

/** The heading, as the validator, the template and the reader all spell it. */
export const FITS_SECTION = 'Fits with the open work';

/** The hint the template shows under the heading, in words a weaker model can follow. */
export const FITS_HINT =
  'One line per task from the open-work list (`fy task spec <id> --open-work`) that this plan touches, in exactly one of these forms: `joins &F12: why` (this becomes a part of &F12), `replaces &F9: why` (the owner’s yes closes &F9), `waits for &F7: why` (this starts when &F7 is done). If none of the listed tasks is alike, write `nothing fits: why`.';
