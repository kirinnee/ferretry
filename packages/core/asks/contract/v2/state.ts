import { defineState } from '@ferretry/kernel/contract';

/**
 * `state/asks/asks.sqlite`: the machine's one agenda (PLAN §2.1) on the kernel's worker-db. `store: 'sqlite'` and not a cache:
 * a wiped cache would lose the request log, the answers feed and the outbox. Import-light on purpose: the database worker
 * loads this file and must not carry zod.
 */
export const AsksDbFile = defineState({ name: 'asks', path: 'asks.sqlite', store: 'sqlite', format: 1 });
