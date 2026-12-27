import type { SessionFileIndexEntry } from '@ferretry/core-ferrets/contract';
import type { SecretPathBase } from '@ferretry/std';
import { visibilityOf } from '../folders/fence.ts';

/** One index's names split by what the Files list may show: ordinary names, and the ordinary dot-entries behind "Show hidden". */
interface Split {
  readonly plain: readonly SessionFileIndexEntry[];
  readonly withHidden: readonly SessionFileIndexEntry[];
}

/** Judged once per index (an index is rebuilt, never edited), so a keystroke never re-judges a hundred thousand names. */
const judged = new WeakMap<readonly SessionFileIndexEntry[], Split>();

/** How many names are judged before the daemon is given its turn again: a few milliseconds of work. */
export const NAMES_AT_ONCE = 1_000;

/** Judges the names from `from` up to `to` into the two lists, in the index's own order. */
function judge(
  files: readonly SessionFileIndexEntry[],
  from: number,
  to: number,
  base: SecretPathBase | undefined,
  into: { readonly plain: SessionFileIndexEntry[]; readonly withHidden: SessionFileIndexEntry[] },
): void {
  for (const file of files.slice(from, to)) {
    const visibility = visibilityOf(file.path, base);
    if (visibility === 'secret') continue;
    into.withHidden.push(file);
    if (visibility === 'plain') into.plain.push(file);
  }
}

/**
 * Judges a new index in slices, before anybody asks for it: judging sixty thousand names in one go holds every other answer
 * of the daemon for a third of a second. `breathe` hands the loop back between two slices.
 */
export async function prepareListing(
  files: readonly SessionFileIndexEntry[],
  base: SecretPathBase | undefined,
  breathe: () => Promise<void>,
): Promise<void> {
  const split = { plain: [], withHidden: [] };
  for (let from = 0; from < files.length; from += NAMES_AT_ONCE) {
    if (from > 0) await breathe();
    judge(files, from, from + NAMES_AT_ONCE, base, split);
  }
  judged.set(files, split);
}

/**
 * The names the Files route may answer from `files`, in the index's own order. A secret name (`visibilityOf`: the ONE
 * predicate the build also applies) is NEVER returned, whatever `showHidden` says — so an index that held one for any reason
 * still never answers it. A dot-entry is returned only with `showHidden`. An index nobody prepared is judged here.
 */
export function listable(
  files: readonly SessionFileIndexEntry[],
  showHidden: boolean,
  base?: SecretPathBase,
): readonly SessionFileIndexEntry[] {
  let split = judged.get(files);
  if (split === undefined) {
    const whole = { plain: [], withHidden: [] };
    judge(files, 0, files.length, base, whole);
    split = whole;
    judged.set(files, split);
  }
  return showHidden ? split.withHidden : split.plain;
}
