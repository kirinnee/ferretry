import type { AskRow } from '../../contract/index.ts';

const sameThing = (one: AskRow['about'], other: AskRow['about']): boolean =>
  one.kind === other.kind && ('ref' in one ? one.ref : undefined) === ('ref' in other ? other.ref : undefined);

/** The open item that took the place of a `superseded` one: raised after it, the same raiser, about the same thing, the newest. `undefined` when there is none. */
export const successorOf = (
  rows: readonly AskRow[],
  closed:
    | (Pick<AskRow, 'id' | 'state' | 'raiser' | 'about' | 'at'> & { readonly closeReason?: string | undefined })
    | undefined,
): AskRow | undefined => {
  if (
    closed === undefined ||
    closed.state === 'open' ||
    closed.closeReason !== 'superseded' ||
    closed.raiser === undefined
  )
    return undefined;
  const about = closed.about;
  return rows
    .filter(
      row =>
        row.state === 'open' &&
        row.id !== closed.id &&
        // Raised after the closed one: an older open question of the same raiser about the same task is not what took its place.
        row.at > closed.at &&
        row.raiser === closed.raiser &&
        (sameThing(row.about, about) ||
          // An older build wrote the program's items about the machine: the one that took such an item's place names its ferret.
          (about.kind === 'machine' && row.raisedBy === 'daemon' && row.type === 'agenda')),
    )
    .sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id))[0];
};
