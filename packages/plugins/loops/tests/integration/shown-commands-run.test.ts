/**
 * EVERY COMMAND LOOPS SHOWS IS RUN (B2 ruling 5). For each key of `SHOWN_COMMANDS` the string the table builds is taken out of the
 * text, its `<placeholders>` are filled with real values, it is split into words the way a shell would, and the real `fy` entry
 * (`packages/cli/bin/fy.ts`, a separate process, as a person types it) runs it against a real `fyd` booted over a temp home.
 * A command that does not run fails here, with the daemon's own sentence. `tests/unit/shown-commands-guard.test.ts` makes sure no
 * text shows a command the table does not build and that every key is named below, so a command cannot be added without being run.
 *
 * SEEDED, never live: the lead ferret is a record written into the home before boot (no `claude` binary is needed or used), and the
 * Board's tasks are made and moved by the Board's own owner commands (new, triage, spec, approve, stage) on the same daemon. Nothing of
 * another package's tests is imported. Invented words only.
 */
import { Database } from 'bun:sqlite';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startOnFreePort } from '../../../../core/kernel/testing/free-port.ts';
import { testDaemon } from '../../../../core/kernel/testing/test-daemon.ts';
import { SHOWN_COMMANDS, SHOWN_FOR, type ShownCommand } from '../../contract/shown-commands.ts';

/** The keys `type()` really ran; the last test says they are all of the table's. */
const RAN = new Set<ShownCommand>();

/** Who types: the person at the machine, the lead (holder of every task here), or the second ferret (owner of the supersede task). */
type Actor = 'owner' | 'lead' | 'second';
const SECOND_ID = 'mwbn0002-5e55c4ee';
const SECOND_NAME = 'Bea';
const ACTOR_OF = { owner: 'owner', lead: 'lead', holder: 'lead', 'owner-ferret': 'second' } as const satisfies Record<
  string,
  Actor
>;

const ROOT = path.resolve(import.meta.dir, '../../../../..');
const STAMP = '2026-12-23T00:00:00.000Z';
const LEAD_ID = 'mwbn0001-5e55c4ee';
const LEAD_NAME = 'Ada';
const RUNTIME = 'claude-default';
/** A reviewer may not run on the builder's runtime. */
const RUNTIME2 = 'claude-second';

const SPEC = `# Make spec

## Goal

Sort the pine ledger.

## Done when

- G1: the ledger is sorted

## Built check

- run: true (proves G1)

## Fits with the open work

nothing fits: a ledger of its own

## Approach

Sort the ledger by hand.

## Decisions

- Keep the old order in a copy.

## Not doing

- Any rewrite of the ledger format.

## Risk

- Low: the copy is kept.
`;

let temp: string;
let home: string;
let leadFolder: string;
let child: ReturnType<typeof Bun.spawn> | undefined;
let admin = '';
let env: Record<string, string> = {};
let logs = '';
/** The real id of each seeded task (the daemon issues them; `F12` is only the example the texts use). */
const ids: Record<'round' | 'stage' | 'drop' | 'supersede' | 'watch', string> = {
  round: '',
  stage: '',
  drop: '',
  supersede: '',
  watch: '',
};

/** Five unrelated tasks: the Board refuses a task that looks like one it already has. */
const TITLES = {
  watch: 'Polish the cedar bench',
  round: 'Paint the harbour fence',
  stage: 'Tune the brass clock',
  drop: 'Mend the orchard gate',
  supersede: 'Sweep the lantern tower',
} as const;

const OWNER_CONFIG: Readonly<Record<string, string>> = {
  'logins/claude-you.yaml': 'harness: claude-code\nstore: ferretry\n',
  [`runtimes/${RUNTIME}.yaml`]: 'login: claude-you\nprofile: default\n',
  [`runtimes/${RUNTIME2}.yaml`]: 'login: claude-you\nprofile: default\n',
  'profiles/default.yaml': 'contents: []\n',
};

async function plant(): Promise<void> {
  for (const sub of ['config', 'state/kernel']) await mkdir(path.join(home, sub), { recursive: true });
  await writeFile(
    path.join(home, 'home.json'),
    JSON.stringify({ format: 1, createdBy: 'shown-commands', createdAt: STAMP }),
  );
  await writeFile(path.join(home, 'config/limits.yaml'), 'enabled: false\n');
  // Work is NOT written here: turning it on is a loosening that the daemon holds for a person unless the host's admin token asks through the
  // config route (`restartWith`), the way cli/tests/integration/support/real-daemon.ts does.
  await writeFile(path.join(home, 'config/runtimes.yaml'), `defaultRuntime: ${RUNTIME}\nautoResume: false\n`);
  await writeFile(path.join(home, 'config/harness-claude-code.yaml'), 'permissionMode: auto\nchannels: false\n');
  await mkdir(path.join(home, 'state/ferrets'), { recursive: true });
  await writeFile(path.join(home, 'state/ferrets/tokens.json'), `${JSON.stringify({ format: 1, tokens: [] })}\n`);
  for (const [file, text] of Object.entries(OWNER_CONFIG)) {
    await mkdir(path.dirname(path.join(home, 'config', file)), { recursive: true });
    await writeFile(path.join(home, 'config', file), text);
  }
  // The lead and a second ferret (the owner of the supersede task): records as a daemon that had started them left them (the shape the
  // realworld rigs plant), working in `leadFolder`.
  for (const [id, name] of [
    [LEAD_ID, LEAD_NAME],
    [SECOND_ID, SECOND_NAME],
  ] as const) {
    const folder = path.join(home, 'state', 'ferrets', id);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    await writeFile(
      path.join(folder, 'ferret.json'),
      `${JSON.stringify({
        format: 1,
        id,
        name,
        role: 'lead',
        harness: 'claude-code',
        runner: 'tmux',
        runtime: RUNTIME,
        folder: leadFolder,
        state: 'stopped',
        createdAt: STAMP,
        stateAt: STAMP,
      })}\n`,
      { mode: 0o600 },
    );
  }
}

/** Another program can take the picked port before fyd binds it: then once more on a fresh one. Any other failure is red at once. */
const boot = (): Promise<void> => startOnFreePort(bootOn);

async function bootOn(port: number): Promise<void> {
  logs = '';
  env = {
    PATH: process.env.PATH ?? '',
    HOME: path.join(temp, 'user-home'),
    FY_HOME: home,
    FY_PORT: String(port),
    FY_URL: `http://127.0.0.1:${port}`,
    LANG: 'C.UTF-8',
    FY_MODEL_CATALOG: 'off',
    FY_LOCAL_MODELS: 'off',
    FY_RELAY_DIRECTORY_ORIGIN: 'off',
    FY_UPDATE_CHECK: 'off',
    FYD_BACKGROUND_DELAY_SECONDS: '3600',
    NO_COLOR: '1',
  };
  const launch = testDaemon(path.join(ROOT, 'packages/core/kernel/host/fyd.ts'));
  const started = Bun.spawn([...launch.cmd], {
    cwd: ROOT,
    env: { ...env, ...launch.env },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  child = started;
  let ready = false;
  const pump = async (stream: ReadableStream<Uint8Array>) => {
    for await (const chunk of stream) {
      logs += new TextDecoder().decode(chunk);
      if (/\bfyd \S+ ready \(/u.test(logs)) ready = true;
    }
  };
  const said = [pump(started.stdout as ReadableStream<Uint8Array>), pump(started.stderr as ReadableStream<Uint8Array>)];
  const until = Date.now() + 90_000;
  while (!ready && Date.now() < until) {
    if (started.exitCode !== null) {
      await Promise.allSettled(said); // its last words say whether the port was taken
      throw new Error(`fyd exited early:\n${logs.slice(-3000)}`);
    }
    await Bun.sleep(200);
  }
  if (!ready) throw new Error(`fyd never became ready:\n${logs.slice(-3000)}`);
  admin = (await readFile(path.join(home, 'state/gate/admin-token'), 'utf8')).trim();
  // A profile or a runtime found on the disk waits for the owner: these are the owner's own.
  const asOwner = { authorization: `Bearer ${admin}`, 'x-ferretry-client': 'cli', 'content-type': 'application/json' };
  const status = (await (await fetch(`${env.FY_URL}/v1/config/status`, { headers: asOwner })).json()) as {
    pending: { path: string; etag: string }[];
  };
  for (const { path: file, etag } of status.pending) {
    const answer = await fetch(`${env.FY_URL}/v1/config/confirm`, {
      method: 'POST',
      headers: asOwner,
      body: JSON.stringify({ path: file, etag }),
    });
    if (!answer.ok) throw new Error(`confirming ${file} answered ${String(answer.status)}`);
  }
}

const LOOPS_ON = 'work: on\nplugins:\n  loops: on\n';

/** `plugins.yaml` through the config route as the host's admin token (the person at the machine), then a restart: the plugins are chosen at boot. */
async function restartWith(text: string, whileDown: () => void = () => undefined): Promise<void> {
  const put = await fetch(`${env.FY_URL}/v1/config/file`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${admin}`, 'x-ferretry-client': 'cli', 'content-type': 'application/json' },
    body: JSON.stringify({ path: 'plugins.yaml', text }),
  });
  if (!put.ok) throw new Error(`writing plugins.yaml failed (${String(put.status)}): ${await put.text()}`);
  await stop();
  whileDown();
  await boot();
}

/** Every row Loops keeps, table by table, read while no daemon runs. */
function loopRows(): Record<string, unknown[]> {
  const db = new Database(path.join(home, 'state/loops/loops.sqlite'));
  try {
    const tables = db
      .query("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all() as {
      name: string;
    }[];
    return Object.fromEntries(tables.map(({ name }) => [name, db.query(`SELECT * FROM "${name}"`).all()]));
  } finally {
    db.close();
  }
}

async function stop(): Promise<void> {
  if (child === undefined) return;
  child.kill('SIGTERM');
  await Promise.race([child.exited, Bun.sleep(10_000)]);
  if (child.exitCode === null) child.kill('SIGKILL');
  await child.exited;
  child = undefined;
}

/**
 * The real `fy`, as a person types it. `as` says who types: the owner at the machine, or the lead (the admin token naming the
 * lead's session, the way a ferret's own shell speaks): the lead's lines (`watch start`, `round start`) are for it.
 */
async function fy(args: readonly string[], as: Actor = 'owner') {
  const cli = Bun.spawn([process.execPath, path.join(ROOT, 'packages/cli/bin/fy.ts'), ...args], {
    cwd: temp,
    env: { ...env, FY_TOKEN: admin, ...(as === 'owner' ? {} : { FY_SESSION_ID: as === 'lead' ? LEAD_ID : SECOND_ID }) },
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 60_000,
  });
  const [code, out, err] = await Promise.all([
    cli.exited,
    new Response(cli.stdout).text(),
    new Response(cli.stderr).text(),
  ]);
  return { code, out, err };
}

/** Words as a shell splits them: spaces separate, double quotes group. */
const words = (line: string): string[] =>
  [...line.matchAll(/"([^"]*)"|(\S+)/gu)].map(found => found[1] ?? (found[2] as string));

/** The shown line for `key` and the task, its placeholders filled with real values; nothing may stay in angle brackets. */
const filled = (key: ShownCommand, task: string, digest?: string): string => {
  const line = SHOWN_COMMANDS[key](task)
    .replaceAll('<path>', leadFolder)
    .replaceAll('<builder-runtime>', RUNTIME)
    .replaceAll('<reviewer-runtime>', RUNTIME2)
    .replaceAll('<command>', 'true')
    .replaceAll('<name>', LEAD_NAME)
    .replaceAll('<why>', 'not needed any more')
    .replaceAll('<what changed>', 'sort the oak ledger instead')
    .replaceAll('<issue>', 'iss-1')
    .replaceAll('<digest>', digest ?? '<digest>');
  expect(line, `${key} still holds a placeholder`).not.toMatch(/<[^>]+>/u);
  expect(line.startsWith('fy ')).toBe(true);
  return line;
};

/**
 * Types the shown line for `key` as the one the table says it is FOR (`SHOWN_FOR`), records that it ran, and answers what the CLI said.
 * `refusal` names a sentence that is itself the right answer (exit 1) for a state that cannot be seeded; none is the default.
 */
async function type(
  key: ShownCommand,
  task: string,
  options: { digest?: string; refusal?: RegExp; also?: string } = {},
) {
  RAN.add(key);
  const line = `${filled(key, task, options.digest)}${options.also ?? ''}`;
  const answer = await fy(words(line).slice(1), ACTOR_OF[SHOWN_FOR[key]]);
  const said = `${line} (as ${SHOWN_FOR[key]}) exited ${String(answer.code)}: ${answer.err}${answer.out}`;
  if (options.refusal !== undefined && answer.code !== 0) {
    expect(answer.code, said).toBe(1);
    expect(`${answer.err}${answer.out}`, said).toMatch(options.refusal);
  } else expect(answer.code, said).toBe(0);
  return answer;
}

/** Writes `text` to a file in the temp folder and answers its path. */
async function file(name: string, text: string): Promise<string> {
  const where = path.join(temp, name);
  await writeFile(where, text);
  return where;
}

/** One owner command that must succeed; its words are the failure. */
async function owner(args: readonly string[]): Promise<void> {
  const done = await fy(args);
  if (done.code !== 0) throw new Error(`fy ${args.join(' ')} answered ${String(done.code)}: ${done.err}${done.out}`);
}

/**
 * Moves the seeded tasks to the state their command acts on, with the Board's own owner commands (triage, spec, approve, stage)
 * on the running daemon. The stalled-with-an-owner-hold state itself cannot be reached by a command (only a tripped round makes it;
 * the unit tests of the hold route prove it), so `task stage … work` runs on a task the owner PARKED (a real resume target) and
 * `task drop` on a task still open.
 */
async function advance(): Promise<void> {
  const spec = await file('pine-spec.md', SPEC);
  const triage = [
    '--kind',
    'make',
    '--size',
    'small',
    '--risk',
    'low',
    '--loop',
    'yes',
    '--loop-why',
    'a wrong order is hard to see',
  ];
  for (const id of [ids.round, ids.stage, ids.supersede]) {
    // The holder decides loop or no loop of its own task here: a word of the owner's it could not turn round later.
    const triaged = await fy(['task', 'triage', id, ...triage], id === ids.round ? 'lead' : 'owner');
    if (triaged.code !== 0)
      throw new Error(`fy task triage answered ${String(triaged.code)}: ${triaged.err}${triaged.out}`);
    await owner(['task', 'stage', id, 'spec', '--reason', 'triaged, the spec is next']);
    await owner(['task', 'spec', id, '--file', spec]);
    await owner(['task', 'approve', id]);
  }
  // parked from work: the stage move records where it resumes (`resumeTo`).
  for (const id of [ids.stage, ids.supersede])
    await owner(['task', 'stage', id, 'parked', '--reason', 'waiting on the oak ledger']);
}

beforeAll(async () => {
  temp = await mkdtemp(path.join(tmpdir(), 'loops-shown-commands-'));
  home = path.join(temp, 'fy-home');
  leadFolder = path.join(temp, 'pine-ridge');
  await mkdir(leadFolder, { recursive: true });
  await mkdir(path.join(temp, 'user-home'), { recursive: true });
  await plant();
  await boot();
  await restartWith(LOOPS_ON);
  // A ferret's task lands only on a board that is ON (the Board is opt-in): the owner switches it on, as he does at the machine.
  const on = await fy(['board', 'on', '--project', 'Unfiled']);
  if (on.code !== 0) throw new Error(`fy board on answered ${String(on.code)}: ${on.err}${on.out}`);
  // Five real tasks through the real `fy task new`; the ids are the daemon's.
  for (const key of Object.keys(ids) as (keyof typeof ids)[]) {
    // The supersede task is made by the second ferret, so it is that ferret's task (its owner); the lead holds it (the assignee).
    const made = await fy(
      [
        'task',
        'new',
        '--kind',
        'feature',
        '--title',
        TITLES[key],
        '--ask',
        `Please ${TITLES[key].toLowerCase()}.`,
        '--ask-source',
        'https://example.test/pine-ledger',
        '--assignee',
        LEAD_NAME,
        '--json',
      ],
      key === 'supersede' ? 'second' : 'owner',
    );
    if (made.code !== 0)
      throw new Error(
        `fy task new answered ${String(made.code)}: ${made.err}${made.out}\nplugins: ${(await fy(['plugin', 'list'])).out}\ndaemon log tail:\n${logs.slice(-3000)}`,
      );
    // The first task id the answer holds (its shape is the Board's: a card inside a response).
    const found = /"id"\s*:\s*"(F\d+)"/u.exec(made.out) ?? /"id"\s*:\s*"([^"]+)"/u.exec(made.out);
    if (found?.[1] === undefined) throw new Error(`no task id in: ${made.out.slice(0, 600)}`);
    ids[key] = found[1];
  }
  await advance();
}, 240_000);

afterAll(async () => {
  await stop();
  if (temp !== undefined) await rm(temp, { recursive: true, force: true });
});

describe('every command Loops shows runs against a real daemon', () => {
  test('watch start: the lead types it and the watch waits for the owner', async () => {
    const started = await type('watchStart', ids.watch);
    expect(started.out).toContain('WAITING FOR THE OWNER');
  }, 90_000);

  test('watch show: reads the waiting watch and prints the digest the daemon made', async () => {
    const shown = await type('watchShow', ids.watch);
    expect(shown.out).toContain('WAITING FOR THE OWNER');
    // The status line itself names the approve command, with the digest it printed on its last line.
    expect(shown.out).toContain(
      SHOWN_COMMANDS.watchApprove(ids.watch, /digest: ([0-9a-f]+)/u.exec(shown.out)?.[1] ?? '?'),
    );
  }, 90_000);

  test('watch approve: the unreadable-card fallback (with the real digest) approves the watch', async () => {
    const digest = /digest: ([0-9a-f]+)/u.exec((await fy(['watch', 'show', ids.watch])).out)?.[1];
    expect(digest).toBeDefined();
    await type('watchApprove', ids.watch, { digest });
    const after = await fy(['watch', 'show', ids.watch, '--json']);
    expect(JSON.parse(after.out).approval).toBe('approved');
  }, 90_000);

  test('watch stop: ends the watch', async () => {
    await type('watchStop', ids.watch);
    const after = await fy(['watch', 'show', ids.watch, '--json']);
    expect(JSON.parse(after.out).state).not.toBe('active');
  }, 90_000);

  test('task loop: a task decided to go without a loop is not put on rounds until its holder turns that round', async () => {
    // The owner approved its plan, so the answer is the owner's from then on: the holder alone is refused, with the owner's words it is taken.
    const no1 = ['task', 'loop', ids.round, 'no', '--why', 'one wording, easy to undo'];
    const alone = await fy(no1, 'lead');
    expect(alone.code, `${alone.err}${alone.out}`).toBe(1);
    expect(`${alone.err}${alone.out}`).toContain('it is not yours to change now');
    const say = async () => await fy([...no1, '--said', 'no loop for this one'], 'lead');
    let no = await say();
    // Just after a start the Board does not know the runs yet and says so: the ferret asks again, as told.
    for (
      const until = Date.now() + 40_000;
      no.err.includes('ask again in a minute') && Date.now() < until;
      no = await say()
    )
      await Bun.sleep(1_000);
    expect(no.code, `${no.err}${no.out}`).toBe(0);
    const refused = await fy(words(filled('roundStart', ids.round)).slice(1), 'lead');
    expect(refused.code).toBe(1);
    expect(`${refused.err}${refused.out}`).toContain(SHOWN_COMMANDS.taskLoop(ids.round));
    await type('taskLoop', ids.round, { also: ' --said "loop it after all"' });
  }, 90_000);

  test('round start: the lead puts the task at work on rounds', async () => {
    const started = await type('roundStart', ids.round);
    expect(started.out).toContain(ids.round);
  }, 90_000);

  test('round show: reads the round', async () => {
    await type('roundShow', ids.round);
  }, 90_000);

  test('task stage work: the owner’s More rounds on a task the rounds stopped', async () => {
    await type('taskStageWork', ids.stage);
    const after = await fy(['task', 'show', ids.stage, '--json']);
    expect(stageOf(after.out)).toBe('work');
  }, 90_000);

  test('task drop: drops a task the rounds stopped', async () => {
    await type('taskDrop', ids.drop);
    const after = await fy(['task', 'show', ids.drop, '--json']);
    expect(stageOf(after.out)).toBe('dropped');
  }, 90_000);

  // DECLARED GAP: no issue can be seeded without a live reviewer: the command's syntax is proved, its success is not. It is typed as the lead
  // on the started round and must be refused with a sentence naming the issue (exit 1), never a usage error.
  test('round rule: the lead rules on an issue (syntax proved, success not)', async () => {
    await type('roundRule', ids.round, { refusal: /iss-1|issue/iu });
  }, 90_000);

  test('a home that never said yes to Loops has it off after the update, and a loop that was running is all there when it is switched on', async () => {
    const running = await fy(['round', 'status', ids.round, '--json']);
    expect(JSON.parse(running.out).state).toBe('active');
    // What a home from before the switch says: work is on, and no line for Loops.
    let before: Record<string, unknown[]> = {};
    await restartWith('work: on\n', () => {
      before = loopRows();
    });
    expect(Object.values(before).flat().length).toBeGreaterThan(0);
    const off = await fy(['round', 'status', ids.round]);
    expect(off.code).not.toBe(0);
    expect(`${off.err}${off.out}`).toContain('Loops is turned off');
    // Nobody waits in silence for a loop that is off: the task says so.
    let task = '';
    for (const until = Date.now() + 30_000; Date.now() < until && !task.includes('stands still'); await Bun.sleep(500))
      task = (await fy(['task', 'show', ids.round, '--json'])).out;
    expect(task).toContain('Loops is off: the loop of this task stands still');

    // The owner's own yes stays a yes, and what ran goes on from its rows.
    let after: Record<string, unknown[]> = {};
    await restartWith(LOOPS_ON, () => {
      after = loopRows();
    });
    expect(after).toEqual(before);
    const again = await fy(['round', 'status', ids.round, '--json']);
    expect(JSON.parse(again.out).state).toBe('active');
  }, 120_000);

  // The Board's own line (its `fy task loop`), so not in this table: typed here because its command is Loops'.
  test('round stop: "no loop" while rounds run names the command that ends them, and it does', async () => {
    const no = await fy(
      ['task', 'loop', ids.round, 'no', '--why', 'he said so', '--said', 'no loop for this one'],
      'lead',
    );
    expect(no.code, `${no.err}${no.out}`).toBe(0);
    const end = /`(fy round stop [^`]+)`/u.exec(no.out)?.[1] ?? '';
    expect(end, no.out).toBe(`fy round stop ${ids.round}`);
    const stopped = await fy(words(end).slice(1), 'lead');
    expect(stopped.code, `${stopped.err}${stopped.out}`).toBe(0);
  }, 90_000);

  test('loop halt --clear: the owner halts every loop with the real verb, then lifts it', async () => {
    const halted = await fy(['loop', 'halt', '--all']);
    expect(halted.code, `fy loop halt --all: ${halted.err}${halted.out}`).toBe(0);
    await type('loopHalt', ids.round);
  }, 90_000);

  test('task supersede: the holder (the lead) is refused, then the task’s owner ferret writes the new spec', async () => {
    // The rule is pinned once: a helper does not supersede a spec.
    const refused = await fy(['task', 'supersede', ids.supersede, '--words', 'sort the oak ledger instead'], 'lead');
    expect(refused.code).not.toBe(0);
    expect(`${refused.err}${refused.out}`).toContain('a helper does not supersede');
    await type('taskSupersede', ids.supersede);
    const after = await fy(['task', 'show', ids.supersede, '--json']);
    expect(stageOf(after.out)).toBe('spec');
  }, 90_000);

  test('resume: the lead names a ferret and the daemon takes it up (its login is not signed in here, so the launch itself is refused)', async () => {
    await type('ferretResume', ids.round, { refusal: /was not started: Login claude-you needs sign-in/u });
  }, 90_000);

  test('every key of the table was run, as the one it is for', () => {
    expect([...RAN].map(String).sort()).toEqual(Object.keys(SHOWN_COMMANDS).sort());
  });
});

/** The stage in `fy task show --json`, whether the card is the document or sits under `card`. */
function stageOf(json: string): string {
  const find = (value: unknown): string | undefined => {
    if (value === null || typeof value !== 'object') return undefined;
    const work = (value as { work?: { stage?: unknown } }).work;
    if (typeof work?.stage === 'string') return work.stage;
    for (const inner of Object.values(value)) {
      const found = find(inner);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  return find(JSON.parse(json)) ?? 'no stage in the answer';
}
