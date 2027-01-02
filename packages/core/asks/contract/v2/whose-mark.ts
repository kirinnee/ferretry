/**
 * WHOSE AN ITEM IS, AS THE READER IS TOLD (`fy topic items`, `fy topic ls`, `fy agenda all`): an item belongs to its ferret, so every list a ferret reads
 * says so from the READER's side and never leaves one unmarked. Marked, not hidden: what another ferret asked is read, but it is no work of the reader's,
 * and an answered item of another ferret is never "your turn".
 *
 *  - the reader's own: `yours`;
 *  - another ferret's: `<name>'s, nothing for you to do`;
 *  - no ferret (the owner's own hand, or one nobody leads): `no ferret yet`.
 *
 * At the owner's terminal nobody reads as a ferret: an item says whose it is, and no word of "you" stands anywhere.
 * @param reader the ferret that reads; absent at the owner's terminal
 * @param whose the ferret whose item it is; absent when none
 */
export function whoseMark(reader: string | undefined, whose: string | undefined): string {
  if (whose === undefined) return 'no ferret yet';
  if (reader === undefined) return `${whose}'s`;
  return whose === reader ? 'yours' : `${whose}'s, nothing for you to do`;
}
