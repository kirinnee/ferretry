import { defineState } from '@ferretry/kernel/contract';

/**
 * The ferret ids that starts have RESERVED, before anything is spawned: one row per (caller, request id, payload digest)
 * in worker-db's own `requests` table, whose stored result is the minted FerretId. The same request id and digest answers
 * the same id, so a start that crashed after its pane existed is replayed onto the one ferret; the same id with another
 * digest is refused. Kept 7 days by worker-db's sweep, in a file of its own (never the 1,000-entry JSON it replaces).
 *
 * Private to Ferrets (`state/ferrets/reservations.sqlite`), opened on a worker thread. `store: 'sqlite'` (not a cache): a
 * cache file is wiped on a format change, which would lose the reservations.
 */
export const ReservationsFile = defineState({
  name: 'reservations',
  path: 'reservations.sqlite',
  store: 'sqlite',
  format: 1,
});
