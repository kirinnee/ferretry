import type { BusPeer, BusRequestId } from '@ferretry/kernel/contract/bus';
import { ProjectLists } from '../../../daemon/features/files/beside.ts';
import type { ProjectIndexCache } from '../../../daemon/features/files/cache.ts';
import { heldLists } from '../../../daemon/features/files/lists.ts';
import type { LookAtNames } from '../../../daemon/features/files/look.ts';
import type { ListsApi } from '../../../daemon/features/files/wire.ts';

/** A look that lets every name through: for a test that has no disk and is not about the look. */
export const EVERYTHING: LookAtNames = async (_project, named) => ({
  files: named.paths.slice(0, named.atMost).map(path => ({ path, name: path.split('/').at(-1) ?? '' })),
  folders: new Set(named.folders),
});

/** The routes' lists over `cache` as the daemon's own, with `peer` as the list program (none: it is not there). */
export function listsOver(cache: ProjectIndexCache, peer?: BusPeer<ListsApi>, said: string[] = []): ProjectLists {
  let asked = 0;
  return new ProjectLists({
    peer: () => peer,
    own: heldLists(cache),
    forgetOwn: key => cache.evict(key),
    newId: () => {
      asked += 1;
      return `r${String(asked)}` as BusRequestId;
    },
    warn: sentence => void said.push(sentence),
  });
}
