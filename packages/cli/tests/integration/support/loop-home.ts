import { Database } from 'bun:sqlite';
import { expect } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './real-daemon.ts';

/**
 * A real daemon whose home holds a task on a running loop, for the tests that prove what Loops does when it is switched off and on again
 * (`loops-off-keeps-a-running-loop-real-daemon.test.ts`, `loops-on-again-keeps-a-running-loop-real-daemon.test.ts`).
 */

const LEAD = 'fx-lead';
/** Loops said yes to, as the owner says it. */
export const LOOPS_ON = 'work: on\nplugins:\n  loops: on\n';
/** A home from before the switch: Work on, no word of Loops. */
export const LOOPS_UNSAID = 'work: on\n';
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

export const ran = async (daemon: RealDaemon, who: string, ...args: string[]) => {
  const done = await daemon.fy(who, args);
  expect(done.code, `fy ${args.join(' ')} (as ${who}): ${done.err}${done.out}`).toBe(0);
  return done;
};

/** The owner writes `plugins.yaml` (it is in effect at once; the plugins it names start with the daemon). */
export const writePlugins = async (daemon: RealDaemon, text: string): Promise<void> => {
  const put = await daemon.call('PUT', '/v1/config/file', { path: 'plugins.yaml', text });
  expect(put.status, put.text).toBe(200);
};

/** Every row Loops keeps, table by table. */
export const loopRows = (daemon: RealDaemon): Record<string, unknown[]> => {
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
export const rowsOf = (rows: Record<string, unknown[]>, task: string): [string, number][] =>
  Object.entries(rows).map(([table, all]) => [
    table,
    all.filter(row => JSON.stringify(row).includes(`"${task}"`)).length,
  ]);

export const runState = async (daemon: RealDaemon, id: string): Promise<unknown> =>
  ((await ran(daemon, 'owner', 'round', 'status', id, '--json')).json as { state?: unknown }).state;

/** Waits until the task says `words`. */
export const says = async (daemon: RealDaemon, id: string, words: string): Promise<void> => {
  let task = '';
  for (const until = Date.now() + 40_000; Date.now() < until && !task.includes(words); await Bun.sleep(500))
    task = (await ran(daemon, 'owner', 'task', 'show', id, '--json')).out;
  expect(task).toContain(words);
};

/** A task with its plan approved, on a loop. */
const onALoop = async (daemon: RealDaemon, folder: string): Promise<string> => {
  const flags = ['--kind', 'feature', '--ask', 'Please sort the ledger.', '--ask-source', 'https://example.test/pine'];
  const made = await ran(daemon, 'owner', 'task', 'new', 'Pine ledger', ...flags, '--assignee', LEAD, '--json');
  const task = (made.json as { task: { id: string } }).task.id;
  await ran(daemon, LEAD, 'task', 'triage', task, '--kind', 'make', '--size', 'small', '--risk', 'low');
  await ran(daemon, 'owner', 'task', 'stage', task, 'spec', '--reason', 'triaged');
  const spec = join(folder, 'spec.md');
  await writeFile(spec, SPEC);
  await ran(daemon, 'owner', 'task', 'spec', task, '--file', spec);
  await ran(daemon, 'owner', 'task', 'approve', task);
  const roles = ['--builder', 'build', '--reviewer', 'check', '--lead', LEAD];
  await ran(daemon, LEAD, 'round', 'start', task, '--folder', folder, ...roles);
  return task;
};

export interface HomeOnALoop {
  readonly daemon: RealDaemon;
  /** The task on the running loop. */
  readonly id: string;
  /** How many rows of each table spoke of the task while its loop ran. */
  readonly running: [string, number][];
}

/** A daemon with Loops on, a task on a loop that is running, and what Loops kept of it. */
export const bootOnALoop = async (): Promise<HomeOnALoop> => {
  const daemon = await bootRealDaemon([{ id: LEAD, mode: 'auto' }], TWO_RUNTIMES, {
    workOn: LOOPS_ON,
    restartable: true,
  });
  try {
    // A round runs in its lead's own work folder: the one beside the daemon's home.
    const folder = join(daemon.home, '..');
    const id = await onALoop(daemon, folder);
    expect(await runState(daemon, id)).toBe('active');
    // Loops tells the Board its running loops every some seconds; the task keeps that in its history.
    await says(daemon, id, 'A loop works on this task now');
    return { daemon, id, running: rowsOf(loopRows(daemon), id) };
  } catch (error) {
    await daemon.dispose();
    throw error;
  }
};
