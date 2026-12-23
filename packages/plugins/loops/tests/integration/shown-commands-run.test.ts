/**
 * EVERY COMMAND LOOPS SHOWS IS RUN (B2 ruling 5). For each key of `SHOWN_COMMANDS` the string the table builds is taken out of the
 * text, its `<placeholders>` are filled with real values, it is split into words the way a shell would, and the real `fy` entry
 * (`packages/cli/bin/fy.ts`, a separate process, as a person types it) runs it against a real `fyd` booted over a temp home.
 * A command that does not run fails here, with the daemon's own sentence. `tests/unit/shown-commands-guard.test.ts` makes sure no
 * text shows a command the table does not build and that every key is named below, so a command cannot be added without being run.
 *
 * SEEDED, never live: the lead ferret is a record written into the home before boot (no `claude` binary is needed or used), and the
 * Board's tasks are made by the real `fy task new`, then moved to the state each command acts on (a make task at work with an
 * approved spec, held for the owner, parked) by the Board's own store while the daemon is stopped. The daemon is booted a second time over
 * that file. Invented words only.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  type Task,
  type TaskId,
  type TriageRecord,
  type WorkBlock,
  WorkBlockSchema,
  workLaneOfTask,
  workSpecOf,
} from '@ferretry/plugin-board/contract';
import { testDaemon } from '../../../../core/kernel/testing/test-daemon.ts';
import { boardDbRig } from '../../../board/tests/support/board-db-rig.ts';
import { SHOWN_COMMANDS, type ShownCommand } from '../../contract/shown-commands.ts';

const ROOT = path.resolve(import.meta.dir, '../../../../..');
const STAMP = '2026-12-23T00:00:00.000Z';
const LEAD_ID = 'mwbn0001-5e55c4ee';
const LEAD_NAME = 'Ada';
const RUNTIME = 'claude-default';
/** A reviewer may not run on the builder's runtime. */
const RUNTIME2 = 'claude-second';

/** The keys this file runs, written out so a reader (and the guard test) can see each one. */
const RUN = [
  'watchStart',
  'watchShow',
  'watchApprove',
  'watchStop',
  'roundStart',
  'roundShow',
  'taskStageWork',
  'taskDrop',
  'taskSupersede',
] as const satisfies readonly ShownCommand[];

const SPEC = `# Make spec

## Goal

Sort the pine ledger.

## Done when

- G1: the ledger is sorted

## Built check

- run: true (proves G1)

## Approach

Sort the ledger by hand.

## Decisions

- Keep the old order in a copy.

## Not doing

- Any rewrite of the ledger format.

## Risk

- Low: the copy is kept.
`;

const TRIAGE: TriageRecord = {
  kind: 'make',
  size: 'small',
  clarity: {
    answers: {
      doneCheckable: true,
      placeKnown: true,
      approachKnown: true,
      inputsReachable: true,
      noBlockingUnknowns: true,
      easyToUndo: true,
    },
    goalUnclear: false,
  },
  discovery: null,
  assumptions: [],
  risk: { level: 'low', tags: [] },
  emergency: false,
} as never;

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
  await writeFile(path.join(home, 'home.json'), JSON.stringify({ format: 1, createdBy: 'shown-commands', createdAt: STAMP }));
  await writeFile(path.join(home, 'config/limits.yaml'), 'enabled: false\n');
  // Work is NOT written here: turning it on is a loosening that the daemon holds for a person unless the host's admin token asks through the
  // config route (`turnWorkOn`), the way cli/tests/integration/support/real-daemon.ts does.
  await writeFile(path.join(home, 'config/runtimes.yaml'), `defaultRuntime: ${RUNTIME}\nautoResume: false\n`);
  await writeFile(path.join(home, 'config/harness-claude-code.yaml'), 'permissionMode: auto\nchannels: false\n');
  await mkdir(path.join(home, 'state/ferrets'), { recursive: true });
  await writeFile(path.join(home, 'state/ferrets/tokens.json'), `${JSON.stringify({ format: 1, tokens: [] })}\n`);
  for (const [file, text] of Object.entries(OWNER_CONFIG)) {
    await mkdir(path.dirname(path.join(home, 'config', file)), { recursive: true });
    await writeFile(path.join(home, 'config', file), text);
  }
  // The lead: a record as a daemon that had started it left it (the shape the realworld rigs plant), working in `leadFolder`.
  const folder = path.join(home, 'state', 'ferrets', LEAD_ID);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  await writeFile(
    path.join(folder, 'ferret.json'),
    `${JSON.stringify({
      format: 1,
      id: LEAD_ID,
      name: LEAD_NAME,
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

async function boot(): Promise<void> {
  logs = '';
  const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('') });
  const port = probe.port;
  await probe.stop(true);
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
  const started = Bun.spawn([...launch.cmd], { cwd: ROOT, env: { ...env, ...launch.env }, stdout: 'pipe', stderr: 'pipe' });
  child = started;
  let ready = false;
  const pump = async (stream: ReadableStream<Uint8Array>) => {
    for await (const chunk of stream) {
      logs += new TextDecoder().decode(chunk);
      if (/\bfyd \S+ ready \(/u.test(logs)) ready = true;
    }
  };
  void pump(started.stdout as ReadableStream<Uint8Array>);
  void pump(started.stderr as ReadableStream<Uint8Array>);
  const until = Date.now() + 90_000;
  while (!ready && Date.now() < until) {
    if (started.exitCode !== null) throw new Error(`fyd exited early:\n${logs.slice(-3000)}`);
    await Bun.sleep(200);
  }
  if (!ready) throw new Error(`fyd never became ready:\n${logs.slice(-3000)}`);
  admin = (await readFile(path.join(home, 'state/gate/admin-token'), 'utf8')).trim();
}

/** `work: on` through the config route as the host's admin token (the person at the machine), then a restart: the plugins are chosen at boot. */
async function turnWorkOn(): Promise<void> {
  const put = await fetch(`${env.FY_URL}/v1/config/file`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${admin}`, 'x-ferretry-client': 'cli', 'content-type': 'application/json' },
    body: JSON.stringify({ path: 'plugins.yaml', text: 'work: on\n' }),
  });
  if (!put.ok) throw new Error(`turning work on failed (${String(put.status)}): ${await put.text()}`);
  await stop();
  await boot();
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
async function fy(args: readonly string[], as: 'owner' | 'lead' = 'owner') {
  const cli = Bun.spawn([process.execPath, path.join(ROOT, 'packages/cli/bin/fy.ts'), ...args], {
    cwd: temp,
    env: { ...env, FY_TOKEN: admin, ...(as === 'lead' ? { FY_SESSION_ID: LEAD_ID } : {}) },
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 60_000,
  });
  const [code, out, err] = await Promise.all([cli.exited, new Response(cli.stdout).text(), new Response(cli.stderr).text()]);
  return { code, out, err };
}

/** Words as a shell splits them: spaces separate, double quotes group. */
const words = (line: string): string[] => [...line.matchAll(/"([^"]*)"|(\S+)/gu)].map(found => found[1] ?? (found[2] as string));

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
    .replaceAll('<digest>', digest ?? '<digest>');
  expect(line, `${key} still holds a placeholder`).not.toMatch(/<[^>]+>/u);
  expect(line.startsWith('fy ')).toBe(true);
  return line;
};

/** Types the shown line for `key` and answers what the CLI said. */
async function type(key: ShownCommand, task: string, as: 'owner' | 'lead' = 'owner', digest?: string) {
  const answer = await fy(words(filled(key, task, digest)).slice(1), as);
  expect(answer.code, `${filled(key, task, digest)} exited ${String(answer.code)}: ${answer.err}${answer.out}`).toBe(0);
  return answer;
}

const approvedSpec = workSpecOf({ version: 1, markdown: SPEC, approved: { via: 'owner', at: STAMP, by: 'owner' } });
const holdOf = (task: string) => ({
  by: 'rounds' as const,
  ask: `loops.trip:${task}:g1:3`,
  since: STAMP,
  words: 'three rounds ended with the same open finding',
});

/** Moves each seeded task to the state its command acts on, in the Board's own store (the daemon is stopped). */
async function seedBoard(): Promise<void> {
  const rig = await boardDbRig(home);
  try {
    const rewrite = async (id: string, work: WorkBlock) => {
      await rig.store.write(id as TaskId, async current => {
        if (current === undefined) throw new Error(`the Board holds no task ${id}`);
        const assignee = LEAD_ID;
        const next: Task = { ...current, owner: LEAD_ID, assignee, work, laneId: workLaneOfTask({ work, assignee }) };
        return { task: next, result: null };
      });
    };
    const make = (extra: Partial<WorkBlock>): WorkBlock =>
      WorkBlockSchema.parse({ kind: 'make', triage: TRIAGE, spec: approvedSpec, ...extra });
    // round start: a make task at work, spec approved, held by the lead.
    await rewrite(ids.round, make({ stage: 'work' }));
    // the stop the rounds made (`stage … work`, `drop`): stalled with the owner hold.
    await rewrite(ids.stage, make({ stage: 'stalled', resumeTo: 'work', ownerHold: holdOf(ids.stage) }));
    await rewrite(ids.drop, make({ stage: 'stalled', resumeTo: 'work', ownerHold: holdOf(ids.drop) }));
    // after the owner chose New spec: parked, hold cleared, the spec still there.
    await rewrite(ids.supersede, make({ stage: 'parked' }));
    // the watch's task: at work (a watch needs only the task to exist).
    await rewrite(ids.watch, make({ stage: 'work' }));
  } finally {
    await rig.dispose();
  }
}

beforeAll(async () => {
  temp = await mkdtemp(path.join(tmpdir(), 'loops-shown-commands-'));
  home = path.join(temp, 'fy-home');
  leadFolder = path.join(temp, 'pine-ridge');
  await mkdir(leadFolder, { recursive: true });
  await mkdir(path.join(temp, 'user-home'), { recursive: true });
  await plant();
  await boot();
  await turnWorkOn();
  // Five real tasks through the real `fy task new`; the ids are the daemon's.
  for (const key of Object.keys(ids) as (keyof typeof ids)[]) {
    const made = await fy(['task', 'new', '--kind', 'feature', '--title', TITLES[key], '--ask', `Please ${TITLES[key].toLowerCase()}.`, '--ask-source', 'https://example.test/pine-ledger', '--assignee', LEAD_NAME, '--json']);
    if (made.code !== 0) throw new Error(`fy task new answered ${String(made.code)}: ${made.err}${made.out}\nplugins: ${(await fy(["plugin", "list"])).out}\ndaemon log tail:\n${logs.slice(-3000)}`);
    // The first task id the answer holds (its shape is the Board's: a card inside a response).
    const found = /"id"\s*:\s*"(F\d+)"/u.exec(made.out) ?? /"id"\s*:\s*"([^"]+)"/u.exec(made.out);
    if (found?.[1] === undefined) throw new Error(`no task id in: ${made.out.slice(0, 600)}`);
    ids[key] = found[1];
  }
  await stop();
  await seedBoard();
  await boot();
}, 240_000);

afterAll(async () => {
  await stop();
  if (temp !== undefined) await rm(temp, { recursive: true, force: true });
});

describe('every command Loops shows runs against a real daemon', () => {
  test('the list names every key of the table, once', () => {
    expect([...RUN].map(String).sort()).toEqual(Object.keys(SHOWN_COMMANDS).sort());
  });

  test('watch start: the lead types it and the watch waits for the owner', async () => {
    const started = await type('watchStart', ids.watch, 'lead');
    expect(started.out).toContain('WAITING FOR THE OWNER');
  }, 90_000);

  test('watch show: reads the waiting watch and prints the digest the daemon made', async () => {
    const shown = await type('watchShow', ids.watch);
    expect(shown.out).toContain('WAITING FOR THE OWNER');
    // The status line itself names the approve command, with the digest it printed on its last line.
    expect(shown.out).toContain(SHOWN_COMMANDS.watchApprove(ids.watch, /digest: ([0-9a-f]+)/u.exec(shown.out)?.[1] ?? '?'));
  }, 90_000);

  test('watch approve: the unreadable-card fallback (with the real digest) approves the watch', async () => {
    const digest = /digest: ([0-9a-f]+)/u.exec((await fy(['watch', 'show', ids.watch])).out)?.[1];
    expect(digest).toBeDefined();
    await type('watchApprove', ids.watch, 'owner', digest);
    const after = await fy(['watch', 'show', ids.watch, '--json']);
    expect(JSON.parse(after.out).approval).toBe('approved');
  }, 90_000);

  test('watch stop: ends the watch', async () => {
    await type('watchStop', ids.watch);
    const after = await fy(['watch', 'show', ids.watch, '--json']);
    expect(JSON.parse(after.out).state).not.toBe('active');
  }, 90_000);

  test('round start: the lead puts the task at work on rounds', async () => {
    const started = await type('roundStart', ids.round, 'lead');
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

  test('task supersede: the new spec of a parked task', async () => {
    await type('taskSupersede', ids.supersede);
    const after = await fy(['task', 'show', ids.supersede, '--json']);
    expect(stageOf(after.out)).toBe('spec');
  }, 90_000);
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
