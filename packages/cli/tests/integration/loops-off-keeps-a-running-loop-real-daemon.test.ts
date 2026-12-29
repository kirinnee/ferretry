import { Database } from 'bun:sqlite';
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * LOOPS STARTS OFF, AND A LOOP THAT WAS RUNNING LOSES NOTHING, on a real daemon with the real `fy`: a home whose line is from before (`loops: on`,
 * which speaks of the watches) has them off after a restart; every row Loops keeps stays as it is; and once the owner says
 * yes the loop is active again. A file of its own: it starts the daemon four times, and a test file may take 30 s.
 */

setDefaultTimeout(180_000);

const LEAD = 'fx-lead';
const LOOPS_ON = 'work: on\nplugins:\n  rounds: on\n';
/** The home of a person who switched loops on before the update: its line says `loops: on`, and that line speaks of the watches alone. */
const BEFORE = 'work: on\nplugins:\n  loops: on\n';
/** Rounds need somebody else to review: two runtimes, none of them ever launched here. */
const TWO_RUNTIMES = {
  'config/logins/test.yaml': 'harness: claude-code\nstore: ferretry\n',
  'config/profiles/plain.yaml': 'contents: []\n',
  'config/runtimes/build.yaml': 'login: test\nprofile: plain\n',
  'config/runtimes/check.yaml': 'login: test\nprofile: plain\n',
};
const SPEC = [
  '# Make spec',
  '## Goal\n\nSort the pine ledger.',
  '## Done when\n\n- G1: the ledger is sorted',
  '## Built check\n\n- run: true (proves G1)',
  '## Fits with the open work\n\nnothing fits: a ledger of its own',
  '## Approach\n\nSort the ledger by hand.',
  '## Decisions\n\n- Keep the old order in a copy.',
  '## Not doing\n\n- Any rewrite of the ledger format.',
  '## Risk\n\n- Low: the copy is kept.\n',
].join('\n\n');

let daemon: RealDaemon;
let folder: string;
/** The task on a running loop, as the home from before the update holds it. */
let id: string;
/** How many rows of each table spoke of the task while its loop ran. */
let running: [string, number][];
beforeAll(async () => {
  daemon = await bootRealDaemon([{ id: LEAD, mode: 'auto' }], TWO_RUNTIMES, { workOn: LOOPS_ON, restartable: true });
  // A round runs in its lead's own work folder: the one beside the daemon's home.
  folder = dirname(daemon.home);
  id = await onALoop();
  expect(await runState(id)).toBe('active');
  // Loops tells the Board its running loops every some seconds; the task keeps that in its history.
  await says(id, 'A loop works on this task now');
  running = rowsOf(loopRows(), id);
  // The update: the same home, on a daemon that has loops off where their own line does not say on.
  await restartWith(BEFORE);
});
afterAll(async () => await daemon?.dispose());

const ran = async (who: string, ...args: string[]) => {
  const done = await daemon.fy(who, args);
  expect(done.code, `fy ${args.join(' ')} (as ${who}): ${done.err}${done.out}`).toBe(0);
  return done;
};

/** The owner writes `plugins.yaml`, and the daemon starts again on it: the plugins are chosen at boot. */
const restartWith = async (text: string): Promise<void> => {
  const put = await daemon.call('PUT', '/v1/config/file', { path: 'plugins.yaml', text });
  expect(put.status, put.text).toBe(200);
  await ran('owner', 'daemon', 'restart');
};

/** Every row Loops keeps, table by table. */
const loopRows = (): Record<string, unknown[]> => {
  const db = new Database(join(daemon.home, 'state/loops/loops.sqlite'));
  try {
    const tables = db
      .query("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all() as { name: string }[];
    return Object.fromEntries(tables.map(({ name }) => [name, db.query(`SELECT * FROM "${name}"`).all()]));
  } finally {
    db.close();
  }
};

/** How many rows of each table speak of the task. */
const rowsOf = (rows: Record<string, unknown[]>, task: string): [string, number][] =>
  Object.entries(rows).map(([table, all]) => [
    table,
    all.filter(row => JSON.stringify(row).includes(`"${task}"`)).length,
  ]);

const runState = async (id: string): Promise<unknown> =>
  ((await ran('owner', 'round', 'status', id, '--json')).json as { state?: unknown }).state;

/** A task with its plan approved, on a loop. */
const onALoop = async (): Promise<string> => {
  const flags = ['--kind', 'feature', '--ask', 'Please sort the ledger.', '--ask-source', 'https://example.test/pine'];
  const made = await ran('owner', 'task', 'new', 'Pine ledger', ...flags, '--assignee', LEAD, '--json');
  const task = (made.json as { task: { id: string } }).task.id;
  await ran(LEAD, 'task', 'triage', task, '--kind', 'make', '--size', 'small', '--risk', 'low');
  await ran('owner', 'task', 'stage', task, 'spec', '--reason', 'triaged');
  const spec = join(folder, 'spec.md');
  await writeFile(spec, SPEC);
  await ran('owner', 'task', 'spec', task, '--file', spec);
  await ran('owner', 'task', 'approve', task);
  const roles = ['--builder', 'build', '--reviewer', 'check', '--lead', LEAD];
  await ran(LEAD, 'round', 'start', task, '--folder', folder, ...roles);
  return task;
};

/** Waits until the task says `words`. */
const says = async (id: string, words: string): Promise<void> => {
  let task = '';
  for (const until = Date.now() + 40_000; Date.now() < until && !task.includes(words); await Bun.sleep(500))
    task = (await ran('owner', 'task', 'show', id, '--json')).out;
  expect(task).toContain(words);
};

describe('Loops starts off', () => {
  it('after an update a home whose line said "loops: on" has loops off, and a running loop is all there when it is switched on', async () => {
    const before = loopRows();
    // The switch-off itself loses none of them (the loop may have written one more until it stopped).
    expect(running.some(([, count]) => count > 0)).toBe(true);
    const kept = new Map(rowsOf(before, id));
    for (const [table, count] of running) expect(kept.get(table) ?? 0, table).toBeGreaterThanOrEqual(count);
    const off = await daemon.fy('owner', ['round', 'status', id]);
    expect(off.code).not.toBe(0);
    expect(`${off.err}${off.out}`).toContain('Loops are turned off');
    expect(`${off.err}${off.out}`).toContain('plugin on rounds');
    // The watches of the same home are on.
    expect((await ran('owner', 'plugin', 'list')).out).toMatch(/^Watches +loops +\S+ +on /mu);
    // Nobody waits in silence for a loop that is off: the task says so.
    await says(id, 'Loops is off: the loop of this task stands still');
    expect(loopRows()).toEqual(before);

    await restartWith(LOOPS_ON);
    expect(await runState(id)).toBe('active');
  });
});
