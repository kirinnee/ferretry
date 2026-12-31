import { displayCallsign, waitsInLine } from '@ferretry/core-ferrets/contract';

/** What a look needs of a ferret to know who waits in the line of starts. */
export interface LineFerret {
  readonly id: string;
  readonly state: string;
  readonly name?: string | undefined;
  readonly parent?: string | undefined;
  readonly waiting?: { readonly condition?: string | undefined } | undefined;
}

/** The memory of one ferret, as the ferret limits' own watcher last read it. */
export interface FerretBytes {
  readonly ferret: string;
  readonly bytes: number | null;
}

/** The ferrets that wait in the line of starts now. */
export const inLine = <F extends LineFerret>(ferrets: readonly F[]): readonly F[] =>
  ferrets.filter(({ state, waiting }) => state === 'starting' && waitsInLine(waiting?.condition) !== undefined);

/** The ferret that uses the most memory, by its name; `undefined` when nothing was read, or the one that does has no name. */
export const mostMemory = (
  ferrets: readonly LineFerret[],
  rows: readonly FerretBytes[],
): { readonly name: string; readonly bytes: number } | undefined => {
  let most: { readonly ferret: string; readonly bytes: number } | undefined;
  for (const { ferret, bytes } of rows)
    if (bytes !== null && bytes > (most?.bytes ?? 0)) most = { ferret, bytes };
  const name = ferrets.find(({ id }) => id === most?.ferret)?.name;
  return most === undefined || name === undefined ? undefined : { name: displayCallsign(name), bytes: most.bytes };
};
