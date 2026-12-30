import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import { mapLimit } from '@ferretry/std';

/** How many archived ferrets are read at once: their records are files, and there may be thousands. */
const READS_AT_ONCE = 16;

/**
 * Whether the record of a ferret that is still kept here names this login: one that runs, one that ended, one in the archive. Such a
 * ferret can be woken, so the id must go on meaning the account it was on. `undefined`: nobody can say now, which is never a no.
 */
export async function keptRecordNames(
  ferrets: Pick<FerretsApi, 'list' | 'get' | 'archivedFerrets'> | undefined,
  login: string,
): Promise<boolean | undefined> {
  if (ferrets === undefined) return undefined;
  try {
    // Asked before and after the list: a ferret that is archived, or comes back, in between is in one of the three.
    const before = ferrets.archivedFerrets?.() ?? [];
    if ((await ferrets.list()).some(ferret => ferret.login === login)) return true;
    const after = ferrets.archivedFerrets === undefined ? [] : ferrets.archivedFerrets();
    if (after === undefined) return undefined;
    let named = false;
    await mapLimit([...new Set([...before, ...after])], READS_AT_ONCE, async id => {
      if (!named && (await ferrets.get(id))?.login === login) named = true;
    });
    return named;
  } catch {
    return undefined;
  }
}
