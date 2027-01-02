/**
 * WHICH FERRETS STAND STOPPED, as far as an answered item has to know it (`replies.ts`): a stopped or archived ferret works on nothing, so what the owner
 * answered before its stop is over, in Done. Kept in the key ledger (`raise_keys`) under a name no caller can have, `<ferret>/<since when>`, so every list
 * and every item reads it in its own query; an older program reads none of it. Ferrets own the fact: it is read again at each change and at a start.
 */
import type { Statement } from '@ferretry/kernel/worker-db';
import type { Plan } from './store/queries.ts';

const STOPPED = '#stopped';
/** Since when a ferret is stopped that is there no more: whatever was answered, it does not work on it. */
export const FOR_GOOD = '9999-12-31T23:59:59.999Z';

/** Whether the ferret of a row stopped at that time or after it. `'0'` follows `'/'`. */
export const stoppedSinceSql = (ferret: string, at: string): string =>
  `EXISTS (SELECT 1 FROM raise_keys z WHERE z.raiser = '${STOPPED}' AND z.raise_key >= ${ferret} || '/' || ${at} AND z.raise_key < ${ferret} || '0')`;

/** What is written of one ferret now: since when it is stopped, or nothing. */
export const planStopped = (ferret: string): Plan => ({
  sql: `SELECT substr(raise_key, length(?1) + 2) AS at FROM raise_keys WHERE raiser = '${STOPPED}' AND raise_key > ?1 || '/' AND raise_key < ?1 || '0' LIMIT 1`,
  params: [ferret],
});

/** Every ferret written down as stopped. */
export const planAllStopped: Plan = {
  sql: `SELECT DISTINCT substr(raise_key, 1, instr(raise_key, '/') - 1) AS ferret FROM raise_keys WHERE raiser = '${STOPPED}' LIMIT 2000`,
  params: [],
};

export const writeStopped = (ferret: string, at: string | undefined): readonly Statement[] => [
  {
    sql: `DELETE FROM raise_keys WHERE raiser = '${STOPPED}' AND raise_key > ?1 || '/' AND raise_key < ?1 || '0'`,
    params: [ferret],
  },
  ...(at === undefined
    ? []
    : [
        {
          sql: `INSERT INTO raise_keys (raiser, raise_key, ask_id) VALUES ('${STOPPED}', ?1 || '/' || ?2, 0)`,
          params: [ferret, at],
        },
      ]),
];
