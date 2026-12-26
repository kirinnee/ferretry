import { Database } from 'bun:sqlite';
import { expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { emptyStats } from '../../../plugins/loops/contract/index.ts';
import OLD from '../../../plugins/loops/tests/fixtures/old-loop-rows.json';
import { spec } from '../../../plugins/loops/tests/support/watch-rig.ts';
import { FsForms } from '../../src/adapters/update/forms-look.ts';
import { compareLooks, type LookResult } from '../../src/lib/update/forms.ts';
import { bootRealDaemon, type RealDaemon } from './support/zz-real-daemon.ts';

setDefaultTimeout(900_000);
const HERE = join(import.meta.dir, '../../../..');
const PART1 = process.env.WAYBACK_PART1 ?? '';
const LEAD = 'fx-lead';
/** `off`: Loops ran once, was filled, and is off at all three stops: then not one row may move. */
const MODE = process.env.WAYBACK_LOOPS ?? 'on';
const OFF = MODE !== 'on';
/** `old`: the loops are MADE by the version before (one stopped, one at work), then Loops goes off, and only then comes the final one. */
const BY_OLD = MODE === 'old';
const forms = new FsForms({ folder: 'updates', file: 'update/forms.json' });
/** What the updater's own rule says of the way back, with the real functions of the final program. */
const rule = async (home: string, before: LookResult): Promise<string> => { const said = compareLooks(before.ok ? before.look : { unreadable: before.why }, await forms.look(home)); return said.same ? 'the updater may go back by itself' : `the updater does NOT go back by itself: "${said.reason}"`; };
const digest = (text: string) => new Bun.CryptoHasher('sha256').update(text).digest('hex').slice(0, 16);
/** The Warden's files of one stop that somebody took over, with both chain facts beside it. */
const wardenFiles = (now: string): Record<string, string> => ({
  'stops.json': `${JSON.stringify({ format: 1, next: 2, points: { 'warden:ended:made-up': { number: 1, stop: { key: 'warden:ended:made-up', kind: 'stopped', by: 'warden', at: now, ferrets: [{ id: 'fx-worker', name: 'worker' }], sentence: 'worker was stuck for an hour.', canDo: ['start it again'] }, openedAt: now, state: 'acked', asked: [], by: 'owner', at: now, outcome: 'handled', closedAt: now, ackedSent: true } } }, null, 2)}\n`,
  'stop-chains.json': `${JSON.stringify({ format: 1, entries: { 'warden:ended:made-up': { tellLeads: 'ended|login-a|3', ownerHasItem: true } } }, null, 2)}\n`,
});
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

test.if(MODE === 'never')('Loops off all the time: before, final, before, final', async () => {
  const daemon = await bootRealDaemon([{ id: LEAD, mode: 'auto' }], RUNTIMES, { workOn: 'work: on\n' });
  try {
    const made = await daemon.fy('owner', ['task', 'new', 'Pine ledger', '--kind', 'feature', '--ask', 'Please sort the ledger.', '--ask-source', 'https://example.test/pine', '--assignee', LEAD, '--json']);
    expect(made.code).toBe(0);
    const folder = async () => (await readdir(join(daemon.home, 'state/loops'), { recursive: true }).catch(() => ['(no such folder)'])).sort();
    const tasks = async () => { const all = await daemon.fy('owner', ['task', 'show', (made.json as { task: { id: string } }).task.id]); return `exit ${String(all.code)} "${(all.out + all.err).split('\n').slice(0, 2).join(' | ')}"`; };
    await Bun.sleep(5000);
    console.log(`WB never: version before: state/loops: ${(await folder()).join(', ')}; tasks ${await tasks()}`);
    const atStart = await folder();
    await daemon.halt();
    const before = await forms.look(daemon.home);
    const wrong: string[] = [];
    for (const [stop, root] of [['stop 1 (final) ', HERE], ['stop 2 (before)', PART1], ['stop 3 (final) ', HERE]] as const) {
      await daemon.program(root);
      await Bun.sleep(35_000);
      const now = await folder();
      const said = await rule(daemon.home, before);
      console.log(`WB never: ${stop}: state/loops: ${now.join(', ')}; ${said}; tasks ${await tasks()}; plugins on: ${(await readFile(join(daemon.home, 'config/plugins.yaml'), 'utf8')).trim()}`);
      if (now.some(name => name.startsWith('rebuild')) || now.join() !== atStart.join()) wrong.push(`a file of the loops at ${stop}`);
      if (!said.includes('may go back')) wrong.push(`${said} at ${stop}`);
      await daemon.halt();
    }
    console.log(`WB never: wrong: ${wrong.length === 0 ? 'nothing' : wrong.join('; ')}`);
    expect(wrong).toEqual([]);
  } finally { await daemon.dispose(); }
});

test.if(MODE !== 'never')('there and back: final, part 1, final', async () => {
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
    let second = '';
    if (BY_OLD) {
      // Row a: a second loop of the version before, ended by its own command, so one is over and one is at work.
      const more = await ran('owner', 'task', 'new', 'Paint the garden fence', '--kind', 'feature', '--ask', 'The fence needs blue colour before spring.', '--ask-source', 'https://example.test/fence', '--assignee', LEAD, '--json');
      second = (more.json as { task: { id: string } }).task.id;
      await ran('owner', 'task', 'triage', second, '--kind', 'make', '--size', 'small', '--risk', 'low', '--loop', 'yes', '--loop-why', 'a wrong order is hard to see');
      await ran('owner', 'task', 'stage', second, 'spec', '--reason', 'triaged');
      await ran('owner', 'task', 'spec', second, '--file', join(folder, 'x/spec.md'));
      await ran('owner', 'task', 'approve', second);
      const other = await mkdtemp(join(daemon.home, '..', 'work-'));
      for (const args of [['init', '-q'], ['commit', '-q', '--allow-empty', '-m', 'a']]) Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd: other });
      await ran(LEAD, 'round', 'start', second, '--folder', other, '--builder', 'build', '--reviewer', 'check');
      await ran(LEAD, 'round', 'stop', second);
      for (const task of [id, second]) console.log(`WB made by the version before: ${task}: ${JSON.stringify(everything(daemon).round_runs?.find(row => row.task === task)).slice(0, 700)}`);
    }
    await daemon.halt();
    const db = open(daemon);
    plant(db, OLD.finished as never, 'F901', 100);
    plant(db, OLD.running as never, 'F902', 200);
    plant(db, OLD.untold as never, 'F903', 300);
    fill(db);
    // An hour old: one that waited longer than a day is given up for its age alone.
    db.query("UPDATE round_outbox SET created_at = ? WHERE task = 'F903'").run(Date.now() - 3600_000);
    db.close();
    const warden = join(daemon.home, 'state/warden');
    await mkdir(warden, { recursive: true, mode: 0o700 });
    const planned = wardenFiles(new Date().toISOString());
    for (const [name, text] of Object.entries(planned)) await writeFile(join(warden, name), text, { mode: 0o600 });
    const wardenNow = async () => Object.fromEntries(await Promise.all(Object.keys(planned).map(async name => [name, await readFile(join(warden, name), 'utf8').catch(() => 'GONE')] as const)));
    const ferretsNow = async () => (await readdir(join(daemon.home, 'state/ferrets'), { withFileTypes: true })).filter(each => each.isDirectory()).map(each => each.name).sort();
    if (OFF) await writeFile(join(daemon.home, 'config/plugins.yaml'), 'work: on\n');
    const planted = everything(daemon);
    const ferretsBefore = await ferretsNow();
    console.log(`WB Loops ${OFF ? 'OFF' : 'ON'}; ferrets before: ${ferretsBefore.join(', ')}`);
    const wrong: string[] = [];
    console.log(`WB planted:          ${counts(planted)}`);
    const stops: Tables[] = [planted];
    const before = await forms.look(daemon.home);
    for (const [stop, root] of [['stop 1 (final) ', HERE], ['stop 2 (before)', PART1], ['stop 3 (final) ', HERE]] as const) {
      await daemon.program(root);
      await Bun.sleep(35_000);
      const rows = everything(daemon);
      stops.push(rows);
      console.log(`WB ${stop}:  ${counts(rows)}`);
      console.log(`WB ${stop}   our run ${id}: ${String(mine(rows)?.state)} "${String(mine(rows)?.reason)}" rebuild=${String(String(mine(rows)?.config).includes('"loop":"rebuild"'))}; F902 ${String(rows.round_runs?.find(row => row.task === 'F902')?.state)}; outbox ${(rows.round_outbox ?? []).map(row => `${String(row.task)}/${String(row.kind)} done=${String(row.done)} tries=${String(row.tries)} voided=${String(row.voided)}`).join('; ')}`);
      console.log(`WB ${stop}   ${await rule(daemon.home, before)}; state/loops: ${(await readdir(join(daemon.home, 'state/loops'), { recursive: true })).sort().join(', ')}`);
      const files = await wardenNow();
      for (const [name, text] of Object.entries(files)) {
        const same = text === planned[name] ? 'the same bytes' : text !== 'GONE' && Bun.deepEquals(JSON.parse(text), JSON.parse(planned[name] ?? '')) ? 'the same content, written again' : 'CHANGED';
        console.log(`WB ${stop}   warden/${name}: ${same} (${digest(text)})`);
        if (same === 'CHANGED') { wrong.push(`${name} at ${stop}`); console.log(`WB   it says now: ${text.replaceAll(/\s+/gu, ' ').slice(0, 700)}`); }
      }
      console.log(`WB ${stop}   warden: ${(await daemon.call('GET', '/v1/warden/status')).status}; ferrets: ${(await ferretsNow()).join(', ')}; plugins on: ${await readFile(join(daemon.home, 'config/plugins.yaml'), 'utf8').then(text => text.trim().replaceAll('\n', ' | '))}`);
      const oldStarts = (rows.round_starts ?? []).filter(row => String(row.task).startsWith('F90')).length;
      if (oldStarts !== (planted.round_starts ?? []).filter(row => String(row.task).startsWith('F90')).length) wrong.push(`an old loop asked for a start at ${stop}`);
      const born = (await ferretsNow()).filter(each => !ferretsBefore.includes(each));
      for (const each of born) { const text = await readFile(join(daemon.home, 'state/ferrets', each, 'ferret.json'), 'utf8').catch(() => ''); if (/F90[1-4]/u.test(text)) wrong.push(`an old loop started ${each} at ${stop}`); console.log(`WB ${stop}   new ferret ${each}: ${text.slice(0, 300)}`); }
      for (const task of OFF ? [] : ['F901', 'F902', 'F903']) {
        const show = await daemon.fy('owner', ['round', 'show', task]);
        console.log(`WB ${stop}   fy round show ${task}: exit ${String(show.code)}: ${(show.out + show.err).split('\n')[0]}`);
        expect(show.code).toBe(0);
      }
      await daemon.halt();
    }
    const gone: string[] = [];
    for (let index = 1; index < stops.length; index += 1)
      for (const [table, rows] of Object.entries(stops[index - 1] as Tables)) {
        if ((stops[index]?.[table]?.length ?? 0) < rows.length) gone.push(`${table} has fewer rows at stop ${String(index)}`);
        const changed = rows.filter(row => !(stops[index]?.[table] ?? []).some(each => JSON.stringify(each) === JSON.stringify(row)));
        if (changed.length > 0 && (OFF || index === 2)) wrong.push(`rows of ${table} moved on the way to stop ${String(index)}`);
        if (OFF && (stops[index]?.[table]?.length ?? 0) !== rows.length) wrong.push(`${table} has another number of rows at stop ${String(index)}`);
        if (changed.length > 0) console.log(`WB written again on the way to stop ${String(index)}: ${table} ${changed.map(row => String(row.task ?? row.id ?? row.slug ?? '?')).join(', ')}`);
        // Which cells: the row is found again by its place, for nothing here is dropped or put in between.
        for (const row of changed) {
          const now = (stops[index]?.[table] ?? [])[rows.indexOf(row)] ?? {};
          console.log(`WB   ${table} ${String(row.task ?? row.id ?? '?')}: ${Object.keys(row).filter(cell => row[cell] !== now[cell]).map(cell => `${cell} ${String(row[cell]).slice(0, 60)} -> ${String(now[cell]).slice(0, 60)}`).join('; ')}`);
        }
      }
    if (OFF) {
      // Both can still be opened and read: the final program with Loops on again.
      await writeFile(join(daemon.home, 'config/plugins.yaml'), 'work: on\nplugins:\n  loops: on\n');
      await daemon.program(HERE);
      const held = JSON.parse((await daemon.call('GET', '/v1/config/status')).text) as { pending?: { path: string; etag: string }[] };
      for (const { path, etag } of held.pending ?? []) await daemon.call('POST', '/v1/config/confirm', { path, etag });
      if ((held.pending ?? []).length > 0) { await daemon.halt(); await daemon.program(HERE); }
      await Bun.sleep(35_000);
      for (const task of [...(BY_OLD ? [id, second] : []), 'F901', 'F902', 'F903']) for (const verb of ['show', 'status']) {
        const read = await daemon.fy('owner', ['round', verb, task]);
        console.log(`WB Loops on again: fy round ${verb} ${task}: exit ${String(read.code)}: ${(read.out + read.err).trim().replaceAll('\n', ' | ').slice(0, 420)}`);
        if (read.code !== 0) wrong.push(`fy round ${verb} ${task} cannot be read`);
      }
      const rows = everything(daemon);
      console.log(`WB Loops on again:   ${counts(rows)}; ferrets: ${(await ferretsNow()).join(', ')}`);
      console.log(`WB Loops on again:   ${(rows.round_runs ?? []).map(row => `${String(row.task)} ${String(row.state)} "${String(row.reason)}"`).join('; ')}`);
      for (const [table, had] of Object.entries(planted)) if ((rows[table]?.length ?? 0) < had.length) wrong.push(`${table} has fewer rows with Loops on again`);
      const born = (await ferretsNow()).filter(each => !ferretsBefore.includes(each));
      for (const each of born) console.log(`WB Loops on again:   new ferret ${each}: ${(await readFile(join(daemon.home, 'state/ferrets', each, 'ferret.json'), 'utf8').catch(() => '')).slice(0, 400)}`);
      await daemon.halt();
    }
    console.log(`WB fewer rows: ${gone.length === 0 ? 'nowhere' : gone.join('; ')}`);
    console.log(`WB wrong: ${wrong.length === 0 ? 'nothing' : wrong.join('; ')}`);
    expect(gone).toEqual([]);
    expect(wrong).toEqual([]);
    for (const rows of stops) expect(mine(rows)?.state).toBe('active');
  } finally { await daemon.dispose(); }
});
