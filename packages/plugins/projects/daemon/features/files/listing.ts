import type { SessionFileIndexEntry } from '@ferretry/core-ferrets/contract';
import type { SecretPathBase } from '@ferretry/std';
import { visibilityOf } from '../folders/fence.ts';

/** One index's names split by what the Files list may show: ordinary names, and the ordinary dot-entries behind "Show hidden". */
interface Split {
  readonly plain: readonly SessionFileIndexEntry[];
  readonly withHidden: readonly SessionFileIndexEntry[];
}

/** Judged once per index (an index is rebuilt, never edited), so a keystroke never re-judges fifty thousand names. */
const judged = new WeakMap<readonly SessionFileIndexEntry[], Split>();

/**
 * The names the Files route may answer from `files`, in the index's own order. A secret name (`visibilityOf`: the ONE
 * predicate the build also applies) is NEVER returned, whatever `showHidden` says — so an index that held one for any reason
 * still never answers it. A dot-entry is returned only with `showHidden`.
 */
export function listable(
  files: readonly SessionFileIndexEntry[],
  showHidden: boolean,
  base?: SecretPathBase,
): readonly SessionFileIndexEntry[] {
  let split = judged.get(files);
  if (split === undefined) {
    const plain: SessionFileIndexEntry[] = [];
    const withHidden: SessionFileIndexEntry[] = [];
    for (const file of files) {
      const visibility = visibilityOf(file.path, base);
      if (visibility === 'secret') continue;
      withHidden.push(file);
      if (visibility === 'plain') plain.push(file);
    }
    split = { plain, withHidden };
    judged.set(files, split);
  }
  return showHidden ? split.withHidden : split.plain;
}
