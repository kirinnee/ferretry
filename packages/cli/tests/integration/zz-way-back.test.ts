import { Database } from 'bun:sqlite';
import { expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { emptyStats } from '../../../plugins/loops/contract/index.ts';
import OLD from '../../../plugins/loops/tests/fixtures/old-loop-rows.json';
import { spec } from '../../../plugins/loops/tests/support/watch-rig.ts';
import { bootRealDaemon, type RealDaemon } from './support/zz-real-daemon.ts';

setDefaultTimeout(900_000);
const HERE = join(import.meta.dir, '../../../..');
const PART1 = process.env.WAYBACK_PART1 ?? '';
const LEAD = 'fx-lead';
const RUNTIMES = {
  'config/logins/test.yaml': 'harness: claude-code\nstore: ferretry\n',
  'config/profiles/plain.yaml': 'contents: []\n',
  'config/runtimes/build.yaml': 'login: test\nprofile: plain\n',
  'config/runtimes/check.yaml': 'login: test\nprofile: plain\n',
};
const SPEC = ['# Make spec', '## Goal\n\nSort the pine ledger.', '## Done when\n\n- G1: the ledger is sorted', '## Built check\n\n- run: true (proves G1)', '## Fits with the open work\n\nnothing fits: a ledger of its own', '## Approach\n\nSort the ledger by hand.', '## Decisions\n\n- Keep the old order in a copy.', '## Not doing\n\n- Any rewrite of the ledger format.', '## Risk\n\n- Low: the copy is kept.\n'].join('\n\n');
type Row = Record<string, string | number | null>;
type Tables = Record<string, Row[]>;
const open = (daemon: RealDaemon) => { const db = new Database(join(daemon.home, 'state/loops/loops.sqlite')); db.run('PRAGMA busy_timeout = 10000'); return db; };
const everything = (daemon: RealDaemon): Tables => {
  const db = open(daemon);
  try {
    const names = db.query("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[];
    return Object.fromEntries(names.map(({ name }) => [name, db.query(`SELECT * FROM "${name}"`).all() as Row[]]));
  } finally { db.close(); }
};
const counts = (rows: Tables) => Object.entries(rows).map(([name, all]) => `${name} ${String(all.length)}`).join(', ');
const insert = (db: Database, table: string, row: Row) => {
  const cells = Object.entries(row);
  db.query(`INSERT INTO ${table} (${cells.map(([name]) => name).join(', ')}) VALUES (${cells.map(() => '?').join(', ')})`).run(...cells.map(([, value]) => value));
};
/** The old runner's rows as another task's, with numbers of their own. */
const plant = (db: Database, tables: Tables, as: string, off: number) => {
  for (const [table, rows] of Object.entries(tables)) for (const row of rows) {
    const text = JSON.stringify(row).replaceAll('F12', as).replaceAll('fy-lead', LEAD).replaceAll(/\b(fnd|iss)-(\d+)/gu, (_all, kind: string, n: string) => `${kind}-${String(Number(n) + off)}`);
    const own = JSON.parse(text) as Row;
    if (typeof own.seq === 'number') own.seq += off;
    insert(db, table, own);
  }
};
const at = Date.now() - 3 * 24 * 3600_000;
const fill = (db: Database) => {
  insert(db, 'round_designs', { task: 'F901', generation: 1, round: 2, head_sha: 'b'.repeat(40), visit: 1, ferret: 'fx-gone', decision: 'redesign', invariant: 'one owner per row', why: 'three doors', started_at: at, deadline: at + 1, answered_at: at + 1 });
  insert(db, 'rulings', { task: 'F901', issue: 'iss-101', round: 2, ruled_by: LEAD, reason: 'seen and settled', finding_id: 'fnd-101', evidence_seen: '[]' });
  insert(db, 'need_view', { task: 'F901', finding_id: 'fnd-101', merged_into: null });
  insert(db, 'watches', { task: 'F904', state: 'stopped', spec_json: JSON.stringify(spec()), stats_json: JSON.stringify(emptyStats('2026-12-20T08:00:00.000Z' as never)), broken_reported: 0, lead: LEAD, creator: LEAD, approved_digest: null, approved_by: null, started_at: at, generation: 1 });
  insert(db, 'checks', { task: 'F904', tick_at: at, at, outcome: 'quiet', reason: 'nothing new' });
  insert(db, 'loops', { slug: 'old-look', project: 'unfiled', state: 'off', creator: 'owner' });
  insert(db, 'runs', { run_id: 'L1:r1', loop_id: 'L1', project: 'unfiled', trigger_key: 'once', round: 1, state: 'done', started_at: at, ended_at: at + 1 });
};

test('there and back: final, part 1, final', async () => {
  const daemon = await bootRealDaemon([{ id: LEAD, mode: 'auto' }], RUNTIMES, { workOn: 'work: on\nplugins:\n  loops: on\n' });
  const ran = async (who: string, ...args: string[]) => {
    const done = await daemon.fy(who, args);
    expect(done.code, `fy ${args.join(' ')}: ${done.err}${done.out}`).toBe(0);
    return done;
  };
  try {
    // A real loop of the final program, started the ordinary way and still running.
    const folder = await mkdtemp(join(daemon.home, '..', 'work-'));
    const git = (...args: string[]) => Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd: folder });
    git('init', '-q'); await writeFile(join(folder, 'a.txt'), 'a\n'); git('add', '-A'); git('commit', '-q', '-m', 'a');
    const made = await ran('owner', 'task', 'new', 'Pine ledger', '--kind', 'feature', '--ask', 'Please sort the ledger.', '--ask-source', 'https://example.test/pine', '--assignee', LEAD, '--json');
    const { id } = (made.json as { task: { id: string } }).task;
    const triage = ['task', 'triage', id, '--kind', 'make', '--size', 'small', '--risk', 'low'];
    const plain = await daemon.fy(LEAD, triage);
    if (plain.code !== 0) await ran(LEAD, ...triage, '--loop', 'yes', '--loop-why', 'a wrong order is hard to see');
    await ran('owner', 'task', 'stage', id, 'spec', '--reason', 'triaged');
    await mkdir(join(folder, 'x'), { recursive: true });
    await writeFile(join(folder, 'x/spec.md'), SPEC);
    await ran('owner', 'task', 'spec', id, '--file', join(folder, 'x/spec.md'));
    await ran('owner', 'task', 'approve', id);
    await ran(LEAD, 'round', 'start', id, '--folder', folder, '--builder', 'build', '--reviewer', 'check');
    const mine = (rows: Tables) => rows.round_runs?.find(row => row.task === id);
    await daemon.halt();
    const db = open(daemon);
    plant(db, OLD.finished as never, 'F901', 100);
    plant(db, OLD.running as never, 'F902', 200);
    plant(db, OLD.untold as never, 'F903', 300);
    fill(db);
    // An hour old: one that waited longer than a day is given up for its age alone.
    db.query("UPDATE round_outbox SET created_at = ? WHERE task = 'F903'").run(Date.now() - 3600_000);
    db.close();
    const planted = everything(daemon);
    console.log(`WB planted:          ${counts(planted)}`);
    const stops: Tables[] = [planted];
    for (const [name, root] of [['stop 1 (final) ', HERE], ['stop 2 (part 1)', PART1], ['stop 3 (final) ', HERE]] as const) {
      await daemon.program(root);
      await Bun.sleep(35_000);
      const rows = everything(daemon);
      stops.push(rows);
      console.log(`WB ${name}:  ${counts(rows)}`);
      console.log(`WB ${name}   our run ${id}: ${String(mine(rows)?.state)} "${String(mine(rows)?.reason)}" rebuild=${String(String(mine(rows)?.config).includes('"loop":"rebuild"'))}; F902 ${String(rows.round_runs?.find(row => row.task === 'F902')?.state)}; outbox ${(rows.round_outbox ?? []).map(row => `${String(row.task)}/${String(row.kind)} done=${String(row.done)} tries=${String(row.tries)} voided=${String(row.voided)}`).join('; ')}`);
      for (const task of ['F901', 'F902', 'F903']) {
        const show = await daemon.fy('owner', ['round', 'show', task]);
        console.log(`WB ${name}   fy round show ${task}: exit ${String(show.code)}: ${(show.out + show.err).split('\n')[0]}`);
        expect(show.code).toBe(0);
      }
      await daemon.halt();
    }
    const gone: string[] = [];
    for (let index = 1; index < stops.length; index += 1)
      for (const [table, rows] of Object.entries(stops[index - 1] as Tables)) {
        if ((stops[index]?.[table]?.length ?? 0) < rows.length) gone.push(`${table} has fewer rows at stop ${String(index)}`);
        const changed = rows.filter(row => !(stops[index]?.[table] ?? []).some(each => JSON.stringify(each) === JSON.stringify(row)));
        if (changed.length > 0) console.log(`WB written again on the way to stop ${String(index)}: ${table} ${changed.map(row => String(row.task ?? row.id ?? row.slug ?? '?')).join(', ')}`);
        // Which cells: the row is found again by its place, for nothing here is dropped or put in between.
        for (const row of changed) {
          const now = (stops[index]?.[table] ?? [])[rows.indexOf(row)] ?? {};
          console.log(`WB   ${table} ${String(row.task ?? row.id ?? '?')}: ${Object.keys(row).filter(cell => row[cell] !== now[cell]).map(cell => `${cell} ${String(row[cell]).slice(0, 60)} -> ${String(now[cell]).slice(0, 60)}`).join('; ')}`);
        }
      }
    console.log(`WB fewer rows: ${gone.length === 0 ? 'nowhere' : gone.join('; ')}`);
    expect(gone).toEqual([]);
    for (const rows of stops) expect(mine(rows)?.state).toBe('active');
  } finally { await daemon.dispose(); }
});
