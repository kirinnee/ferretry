/**
 * AGE T2, LET THE OLD BUILD ARCHIVE IT BY ITSELF (geary, topics walk). The filled home's T2 holds one closed item; this moves ONLY the dates
 * of T2's own items (while no daemon runs) back by 10 days, starts the OLD build once, waits until the build itself archives T2 (its
 * retention checks every 15 minutes), stops it, and prints the counts as column 0.
 *
 *   bun scripts/test/topics-walk/age-and-archive.ts <old-root> <gen-dir (holds fy-home and user-home)> <T2 id> [--wait-seconds 1200]
 */
import { Database } from 'bun:sqlite';
import { join, resolve } from 'node:path';
import { boot, call, rigOf } from './lib.ts';
import { countHome } from './counts.ts';

const OLD = resolve(process.argv[2] ?? '');
const GEN = resolve(process.argv[3] ?? '');
const T2 = process.argv[4] ?? '';
const waitAt = process.argv.indexOf('--wait-seconds');
const WAIT = waitAt < 0 ? 1200 : Number(process.argv[waitAt + 1]);
if (process.argv[2] === undefined || process.argv[3] === undefined || T2 === '')
  throw new Error('usage: age-and-archive.ts <old-root> <gen-dir> <T2 id>');
const rig = rigOf(GEN);
const say = (text: string): void => console.log(text);

const shift = (iso: string): string => new Date(Date.parse(iso) - 10 * 24 * 3600_000).toISOString();
if (!process.argv.includes('--no-shift')) {
  const db = new Database(join(rig.home, 'state/asks/asks.sqlite'));
  const t2 = Number(T2.replace(/^A/u, ''));
  const items = (db.query('SELECT ask_id FROM ask_objects WHERE topic_id = ?').all(t2) as { ask_id: number }[]).map(
    r => r.ask_id,
  );
  say(`# T2 ${T2}: its own items are ${JSON.stringify(items)}`);
  for (const id of items) {
    for (const [table, column, key] of [
      ['asks', 'raised_at', 'id'],
      ['asks', 'closed_at', 'id'],
      ['ask_acts', 'at', 'ask_id'],
      ['ask_versions', 'at', 'ask_id'],
      ['ask_messages', 'at', 'ask_id'],
      ['ask_objects', 'updated_at', 'ask_id'],
    ] as const) {
      const values = (
        db
          .query(`SELECT DISTINCT "${column}" AS v FROM "${table}" WHERE "${key}" = ? AND "${column}" IS NOT NULL`)
          .all(id) as { v: string }[]
      ).map(r => r.v);
      for (const value of values)
        db.query(`UPDATE "${table}" SET "${column}" = ? WHERE "${key}" = ? AND "${column}" = ?`).run(
          shift(value),
          id,
          value,
        );
      const rows = values;
      say(`# dates moved: ${table}.${column} of ask ${String(id)}: ${String(rows.length)} rows`);
    }
  }
  db.close();
}

const d = await boot(rig, OLD);
say(`# old build started, waiting for it to archive ${T2} by itself (up to ${String(WAIT)} s)`);
let archived = false;
for (let waited = 0; waited <= WAIT; waited += 20) {
  const read = await call(d, 'GET', `/v1/topics/${T2}`);
  const state = String(read.json?.state ?? read.status);
  if (state === 'archived') {
    archived = true;
    say(`# ${T2} archived by the old build after ${String(waited)} s`);
    break;
  }
  if (waited % 120 === 0) say(`# ${String(waited)} s: ${T2} is ${state}`);
  await Bun.sleep(20_000);
}
// ten more seconds so a second activity read can finish
await Bun.sleep(10_000);
say(`# daemon stood ${String(await d.stop())} s, T2 archived: ${String(archived)}`);
console.log(JSON.stringify(countHome(rig.home, '0 as filled (after T2 archived)')));
