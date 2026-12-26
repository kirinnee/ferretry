import { defineState } from '@ferretry/kernel/contract';
import { REBUILD_BOOKS } from './rebuild/book.ts';

/**
 * `state/loops/loops.sqlite`: loops, runs and cursors (PLAN §2.3), on the kernel's worker-db. `schema: 1`, no migration.
 * `store: 'sqlite'` and not a cache: a wiped cache would lose the request log and the outbox.
 */
export const LOOPS_STORE = defineState({ name: 'loops', path: 'loops.sqlite', store: 'sqlite', format: 1 });

/** Everything Loops keeps in `state/loops/`: the rows, and one book per task on the rebuild loop. */
export const LOOPS_STATE = [LOOPS_STORE, REBUILD_BOOKS] as const;
