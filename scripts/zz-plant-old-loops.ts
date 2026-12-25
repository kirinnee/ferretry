/**
 * bun scripts/zz-plant-old-loops.ts <home> <lead ferret id>
 * Writes the rows of three loops of the kind that is gone, and one row or more of every other kept table, into the loops database of a TEST home.
 * The daemon of that home has to be stopped, and has to have run once with Loops on (it makes the database). Made-up values only.
 */
import { Database } from 'bun:sqlite';
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { emptyStats } from '../packages/plugins/loops/contract/index.ts';
import OLD from '../packages/plugins/loops/tests/fixtures/old-loop-rows.json';
import { spec } from '../packages/plugins/loops/tests/support/watch-rig.ts';

const [home, lead] = process.argv.slice(2);
if (home === undefined || lead === undefined) throw new Error('usage: zz-plant-old-loops.ts <home> <lead ferret id>');
const at = realpathSync(home);
if ([join(homedir(), '.ferretry'), join(homedir(), '.ferretry5')].some(real => at === real || at.startsWith(`${real}/`)))
  throw new Error(`${at} is a home somebody uses: this script writes into test homes only`);
const file = join(at, 'state/loops/loops.sqlite');
if (!existsSync(file)) throw new Error(`${file} is not there: start the daemon once with Loops on, then stop it`);

type Row = Record<string, string | number | null>;
const db = new Database(file);
db.run('PRAGMA busy_timeout = 10000');
const insert = (table: string, row: Row): void => {
  const cells = Object.entries(row);
  db.query(`INSERT INTO ${table} (${cells.map(([name]) => name).join(', ')}) VALUES (${cells.map(() => '?').join(', ')})`).run(...cells.map(([, value]) => value));
};
/** The rows the old runner wrote itself, as another task's, with numbers of their own. */
const plant = (tables: Record<string, readonly object[]>, as: string, off: number): void => {
  for (const [table, rows] of Object.entries(tables))
    for (const row of rows) {
      const text = JSON.stringify(row).replaceAll('F12', as).replaceAll('fy-lead', lead).replaceAll(/\b(fnd|iss)-(\d+)/gu, (_all, kind: string, n: string) => `${kind}-${String(Number(n) + off)}`);
      const own = JSON.parse(text) as Row;
      if (typeof own.seq === 'number') own.seq += off;
      insert(table, own);
    }
};
const then = Date.now() - 3 * 24 * 3600_000;
db.transaction(() => {
  plant(OLD.finished, 'F901', 100);
  plant(OLD.running, 'F902', 200);
  plant(OLD.untold, 'F903', 300);
  // An hour old: a message that waited longer than a day is given up for its age alone.
  db.query("UPDATE round_outbox SET created_at = ? WHERE task = 'F903'").run(Date.now() - 3600_000);
  insert('round_designs', { task: 'F901', generation: 1, round: 2, head_sha: 'b'.repeat(40), visit: 1, ferret: 'fx-gone', decision: 'redesign', invariant: 'one owner per row', why: 'three doors', started_at: then, deadline: then + 1, answered_at: then + 1 });
  insert('rulings', { task: 'F901', issue: 'iss-101', round: 2, ruled_by: lead, reason: 'seen and settled', finding_id: 'fnd-101', evidence_seen: '[]' });
  insert('need_view', { task: 'F901', finding_id: 'fnd-101', merged_into: null });
  insert('watches', { task: 'F904', state: 'stopped', spec_json: JSON.stringify(spec()), stats_json: JSON.stringify(emptyStats('2026-12-20T08:00:00.000Z' as never)), broken_reported: 0, lead, creator: lead, approved_digest: null, approved_by: null, started_at: then, generation: 1 });
  insert('checks', { task: 'F904', tick_at: then, at: then, outcome: 'quiet', reason: 'nothing new' });
  insert('loops', { slug: 'old-look', project: 'unfiled', state: 'off', creator: 'owner' });
  insert('runs', { run_id: 'L1:r1', loop_id: 'L1', project: 'unfiled', trigger_key: 'once', round: 1, state: 'done', started_at: then, ended_at: then + 1 });
})();
const names = db.query("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[];
console.log(names.map(({ name }) => `${name} ${String((db.query(`SELECT count(*) AS n FROM "${name}"`).get() as { n: number }).n)}`).join(', '));
db.close();
