/**
 * WHO ASKS, in the words of a row: the ferret that raised a Request (its callsign, cased the way the app shows one); nobody for what the machine
 * itself raised, whose row says only the time. The row has the facts already (`raisedBy`, `from`); only the ferret's name comes from the ferrets list.
 */
import type { AskRow } from '../../../contract/v2/index.ts';

const SYSTEM_CALLSIGN = /^(warden|learning|pack)-([0-9a-f]{6})$/iu;

/**
 * A callsign as the app shows it: `ms-98` is `Ms-98`; a system ferret's keeps its digits in capitals (`warden-00002A`). The same rule as
 * `displayCallsign` of the Ferrets contract, kept here so Asks reads no other package for a word.
 */
export const callsignWords = (raw: string): string => {
  const slug = raw.trim();
  const system = SYSTEM_CALLSIGN.exec(slug);
  if (system?.[1] !== undefined && system[2] !== undefined && Number.parseInt(system[2], 16) !== 0)
    return `${system[1].toLowerCase()}-${system[2].toUpperCase()}`;
  return slug
    .split('-')
    .map(part => (part === '' ? part : `${part[0]?.toUpperCase() ?? ''}${part.slice(1)}`))
    .join('-');
};

/** Who a row comes from: the ferret's name when a ferret raised it, else nobody. */
export const whoAsks = (
  row: Pick<AskRow, 'raisedBy' | 'from'>,
  names: ReadonlyMap<string, string>,
): string | undefined =>
  row.raisedBy === 'agent' && row.from !== undefined ? callsignWords(names.get(row.from) ?? row.from) : undefined;
