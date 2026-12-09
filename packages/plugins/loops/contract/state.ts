import { defineState } from '@ferretry/kernel/contract';

/**
 * `state/loops/loops.sqlite`: loops, runs and cursors (PLAN §2.3), on the kernel's worker-db. `schema: 1`, no migration.
 * `store: 'sqlite'` and not a cache: a wiped cache would lose the request log and the outbox.
 */
export const LOOPS_STORE = defineState({ name: 'loops', path: 'loops.sqlite', store: 'sqlite', format: 1 });
