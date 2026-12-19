/** A process that starts one huge mutation and says so: the parent kills it with SIGKILL while it runs. */
import { SELF_CALLER, requestDigest } from '../../../../worker-db/index.ts';
import { rig } from './worker-db-rig.ts';

const home = process.argv[2];
const rows = Number(process.argv[3]);
if (home === undefined || !Number.isInteger(rows)) throw new Error('usage: worker-db-child <home> <rows>');
const { open } = await rig(home);
const db = await open({ deadlineMs: 120_000 });
const pending = db.mutate({
  request: { caller: SELF_CALLER, requestId: 'kill-child', digest: requestDigest('kill-child'), result: 'null' },
  statements: [
    {
      sql: `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
            INSERT INTO cards (id, title) SELECT i, 'row-' || i FROM n`,
      params: [rows],
    },
  ],
});
console.log('started');
const answer = await pending;
console.log(answer.ok ? 'done' : 'failed');
process.exit(0);
