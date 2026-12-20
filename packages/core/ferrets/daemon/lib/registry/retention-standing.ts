import type { FerretId } from '../../../contract/index.ts';
import type { LineageIndex } from './lineage-index.ts';

/** Disk documents cannot prove deletion: an archived ferret with an unreadable document is still present. */
export function retentionStanding(deps: {
  readonly committed: () => boolean;
  readonly lineage: Pick<LineageIndex, 'get'>;
}): (id: FerretId) => Promise<'present' | 'gone' | 'unavailable'> {
  return async id => {
    if (!deps.committed()) return 'unavailable';
    const row = deps.lineage.get(id);
    return row === undefined || row.purge !== undefined ? 'gone' : 'present';
  };
}
