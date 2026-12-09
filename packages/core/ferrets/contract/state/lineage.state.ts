import { defineState } from '@ferretry/kernel/contract';

/**
 * The LINEAGE INDEX (CORE-21): one small row for every ferret ever started (id, parent, mode, state, when it ended,
 * archived), the authority for `mayTouch` / `isAncestorOf` and the source the archive pass picks due ferrets from by
 * end time. Private to Ferrets (`state/ferrets/lineage.sqlite`), opened on a worker thread. `store: 'sqlite'`, never a
 * cache: a cache file is wiped on a format change, which would forget who started whom.
 */
export const LineageFile = defineState({
  name: 'lineage',
  path: 'lineage.sqlite',
  store: 'sqlite',
  format: 1,
});
