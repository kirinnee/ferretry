/**
 * GOING BACK AND FORWARD (Work 3, brief section 8): "Going back to 0cea98bb65: the old build must start, list both, and never run
 * something he did not approve." One real `fyd` home is used by three builds in turn, in a row:
 *
 *   1. NEW (this tree) writes two watches (A approved by the owner with the NEW digest, B left pending) and raises the owner's item
 *      for B (`loops.watch:` raiseKey).
 *   2. OLD (the checkout at `0cea98bb65`, whose approval is a hash of the spec alone) boots over the SAME home: it must start, list
 *      both watches, and run NO probe for either (it cannot recognise A's new-format approval, and B never had one). The owner's
 *      open items must be the same ones.
 *   3. NEW again: A runs again, B still does not, the same items are open (none twice), A's row is still approved.
 *
 * Nothing here is seeded but the lead ferret and the Board's tasks (the way shown-commands-run.test.ts does). Invented words only.
 *
 * NEEDS `ROLLBACK_OLD_CHECKOUT`: the path of a checkout of `0cea98bb65` with `bun install` already run (made on the server before the
 * run: `git worktree add <path> 0cea98bb65 && cd <path> && bun install`). Without it the proof is SKIPPED, loudly, never passed.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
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

const NEW_ROOT = path.resolve(import.meta.dir, '../../../../..');
const OLD_ROOT = process.env.ROLLBACK_OLD_CHECKOUT;
const STAMP = '2026-12-23T00:00:00.000Z';
const LEAD_ID = 'mwbn0002-7a11c3de';
const LEAD_NAME = 'Ada';
const RUNTIME = 'claude-default';
/** The smallest `--every` the watch spec allows (MIN_EVERY_SEC). A first probe is due at the watch's start, the next 30 s later. */
const EVERY = 30;
/** Long enough for two due probes of an `--every 30` watch to have been missed or run. */
const OLD_OBSERVE_MS = 50_000;
const RAN_WITHIN_MS = 75_000;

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

type Build = 'new' | 'old';
let temp: string;
let home: string;
let leadFolder: string;
let markers: string;
let child: ReturnType<typeof Bun.spawn> | undefined;
let admin = '';
let env: Record<string, string> = {};
let logs = '';
let running: Build = 'new';
const ids = { approved: '', pending: '' };
const TITLES = { approved: 'Polish the cedar bench', pending: 'Paint the harbour fence' } as const;
/** What step 1 recorded, and what steps 2 and 3 must find again. */
let digestApproved = '';
let digestPending = '';
let itemsBefore: string[] = [];

const rootOf = (build: Build): string => (build === 'new' ? NEW_ROOT : (OLD_ROOT as string));
const marker = (name: 'ran-approved' | 'ran-pending') => path.join(markers, name);

const OWNER_CONFIG: Readonly<Record<string, string>> = {
  'logins/claude-you.yaml': 'harness: claude-code\nstore: ferretry\n',
  [`runtimes/${RUNTIME}.yaml`]: 'login: claude-you\nprofile: default\n',
  'profiles/default.yaml': 'contents: []\n',
};

async function plant(): Promise<void> {
  for (const sub of ['config', 'state/kernel', 'state/ferrets']) await mkdir(path.join(home, sub), { recursive: true });
  await writeFile(path.join(home, 'home.json'), JSON.stringify({ format: 1, createdBy: 'rollback-forward', createdAt: STAMP }));
  await writeFile(path.join(home, 'config/limits.yaml'), 'enabled: false\n');
  await writeFile(path.join(home, 'config/runtimes.yaml'), `defaultRuntime: ${RUNTIME}\nautoResume: false\n`);
  await writeFile(path.join(home, 'config/harness-claude-code.yaml'), 'permissionMode: auto\nchannels: false\n');
  await writeFile(path.join(home, 'state/ferrets/tokens.json'), `${JSON.stringify({ format: 1, tokens: [] })}\n`);
  for (const [file, text] of Object.entries(OWNER_CONFIG)) {
    await mkdir(path.dirname(path.join(home, 'config', file)), { recursive: true });
    await writeFile(path.join(home, 'config', file), text);
  }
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

/** Starts the daemon of `build` over the one home. The old one is the old tree's own fyd, run from the old checkout. */
async function boot(build: Build): Promise<void> {
  logs = '';
  running = build;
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
    // The timers must run: a watch is only proved "not run" if the daemon was awake to run it.
    FYD_BACKGROUND_DELAY_SECONDS: '1',
    NO_COLOR: '1',
  };
  const launch = testDaemon(path.join(rootOf(build), 'packages/core/kernel/host/fyd.ts'));
  const started = Bun.spawn([...launch.cmd], {
    cwd: rootOf(build),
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
  void pump(started.stdout as ReadableStream<Uint8Array>);
  void pump(started.stderr as ReadableStream<Uint8Array>);
  const until = Date.now() + 90_000;
  while (!ready && Date.now() < until) {
    if (started.exitCode !== null) throw new Error(`${build} fyd exited early:\n${logs.slice(-3000)}`);
    await Bun.sleep(200);
  }
  if (!ready) throw new Error(`${build} fyd never became ready:\n${logs.slice(-3000)}`);
  admin = (await readFile(path.join(home, 'state/gate/admin-token'), 'utf8')).trim();
}

async function stop(): Promise<void> {
  if (child === undefined) return;
  child.kill('SIGTERM');
  await Promise.race([child.exited, Bun.sleep(10_000)]);
  if (child.exitCode === null) child.kill('SIGKILL');
  await child.exited;
  child = undefined;
}

async function turnWorkOn(): Promise<void> {
  const put = await fetch(`${env.FY_URL}/v1/config/file`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${admin}`, 'x-ferretry-client': 'cli', 'content-type': 'application/json' },
    body: JSON.stringify({ path: 'plugins.yaml', text: 'work: on\n' }),
  });
  if (!put.ok) throw new Error(`turning work on failed (${String(put.status)}): ${await put.text()}`);
  await stop();
  await boot('new');
}

/** The real `fy` of the build that is running (the old CLI talks to the old daemon). */
async function fy(args: readonly string[], as: 'owner' | 'lead' = 'owner') {
  const cli = Bun.spawn([process.execPath, path.join(rootOf(running), 'packages/cli/bin/fy.ts'), ...args], {
    cwd: temp,
    env: { ...env, FY_TOKEN: admin, ...(as === 'lead' ? { FY_SESSION_ID: LEAD_ID } : {}) },
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 60_000,
  });
  const [code, out, err] = await Promise.all([cli.exited, new Response(cli.stdout).text(), new Response(cli.stderr).text()]);
  return { code, out, err };
}

const ok = async (args: readonly string[], as: 'owner' | 'lead' = 'owner') => {
  const answer = await fy(args, as);
  expect(answer.code, `fy ${args.join(' ')} (${running}) exited ${String(answer.code)}: ${answer.err}${answer.out}`).toBe(0);
  return answer;
};

const watchRow = async (task: string) => JSON.parse((await ok(['watch', 'show', task, '--json'])).out) as {
  approval: string;
  state: string;
  digest: string;
};

/** What each endpoint tried answered last (status + first 600 chars), printed when a poll times out so the failure explains itself. */
let lastRaw = '';

/**
 * The owner's OPEN asks that belong to a watch of this proof, as sorted `id=title` lines (plus ` [raiseKey]` when the full ask shows
 * it). Read the way the owner's app does: `GET /v1/agenda/asks?state=open` (the Asks v2 Find, owner-wide), NOT the machine agenda
 * (that holds only v1 machine items such as the Board's "nobody working on them"). A raise key is private to its raiser, so the ask is
 * told by its title (`<task>: a watch waits for your approval`) and the task it is about. Read only. A non-200 is recorded as
 * `HTTP-<status>` so an answer that changed between builds shows up as a difference.
 */
async function loopsItems(): Promise<string[]> {
  const headers = { authorization: `Bearer ${admin}`, 'x-ferretry-client': 'cli' };
  const raw: string[] = [];
  const get = async (route: string) => {
    const res = await fetch(`${env.FY_URL}${route}`, { headers });
    const text = await res.text();
    raw.push(`GET ${route} -> ${String(res.status)} ${text.slice(0, 600)}`);
    return { res, text };
  };
  const found: string[] = [];
  try {
    const list = await get('/v1/agenda/asks?state=open&limit=200');
    if (!list.res.ok) found.push(`asks/HTTP-${String(list.res.status)}`);
    else {
      const rows = (JSON.parse(list.text) as { rows?: { id: string; title?: string; about?: { ref?: string } }[] }).rows ?? [];
      for (const row of rows) {
        // Only the PENDING watch's item is compared: the approved watch's item closes only once its lead can be told (a seeded lead has no session), which is the design, not a difference between builds.
        const mine = [ids.pending].some(task => row.title?.startsWith(`${task}: a watch waits`) === true || row.about?.ref === task);
        if (!mine) continue;
        const full = await get(`/v1/agenda/asks/${encodeURIComponent(row.id)}`);
        const key = full.res.ok ? (JSON.parse(full.text) as { raiseKey?: string }).raiseKey : undefined;
        found.push(`${row.id}=${row.title ?? ''}${key === undefined ? '' : ` [${key}]`}`);
      }
    }
  } finally {
    // The other places an item could be, so a miss says where to look next.
    for (const route of ['/v1/requests', '/v1/agenda/open', '/v1/machine/agenda']) await get(route).catch(() => undefined);
    lastRaw = raw.join('\n');
  }
  return found.sort();
}

/** The tail of every `*.log` file under the home's state folder (best effort: a failure to read says so), for a failure message. */
async function homeLogs(): Promise<string> {
  try {
    const out: string[] = [];
    for await (const file of new Bun.Glob('state/**/*.log').scan({ cwd: home })) {
      out.push(`--- ${file}\n${(await readFile(path.join(home, file), 'utf8')).slice(-1500)}`);
    }
    return out.join('\n') || '(no log files)';
  } catch (error) {
    return `(could not read the log files: ${String(error)})`;
  }
}

async function until<T>(what: string, ms: number, read: () => Promise<T | undefined>): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error(`${what}: not seen within ${String(ms / 1000)} s (${running})\nagenda as read last:\n${lastRaw}\ndaemon log tail:\n${logs.slice(-2000)}\nlog files:\n${await homeLogs()}`);
    await Bun.sleep(1000);
  }
}

async function seedBoard(): Promise<void> {
  const rig = await boardDbRig(home);
  try {
    const approvedSpec = workSpecOf({ version: 1, markdown: SPEC, approved: { via: 'owner', at: STAMP, by: 'owner' } });
    for (const id of [ids.approved, ids.pending]) {
      await rig.store.write(id as TaskId, async current => {
        if (current === undefined) throw new Error(`the Board holds no task ${id}`);
        const work: WorkBlock = WorkBlockSchema.parse({ kind: 'make', triage: TRIAGE, spec: approvedSpec, stage: 'work' });
        const next: Task = { ...current, owner: LEAD_ID, assignee: LEAD_ID, work, laneId: workLaneOfTask({ work, assignee: LEAD_ID }) };
        return { task: next, result: null };
      });
    }
  } finally {
    await rig.dispose();
  }
}

const startWatch = (task: string, markerFile: string) =>
  ok(
    ['watch', 'start', task, '--probe', 'command', '--target', `touch ${markerFile}`, '--every', String(EVERY), '--rule', 'exit-nonzero', '--wake', LEAD_NAME],
    'lead',
  );

const missing = OLD_ROOT === undefined || OLD_ROOT === '';
const suite = missing ? describe.skip : describe;

if (missing) {
  describe('going back and forward', () => {
    test.skip('SKIPPED, NOT PROVED: set ROLLBACK_OLD_CHECKOUT to a checkout of 0cea98bb65 with node_modules installed', () => {});
  });
}

beforeAll(async () => {
  if (missing) return;
  // Fail loud on a half-made checkout: a missing file here would otherwise look like "the old build never ran anything".
  for (const needed of ['packages/core/kernel/host/fyd.ts', 'packages/cli/bin/fy.ts', 'node_modules']) {
    if (!existsSync(path.join(OLD_ROOT as string, needed))) throw new Error(`ROLLBACK_OLD_CHECKOUT ${OLD_ROOT} has no ${needed}`);
  }
  temp = await mkdtemp(path.join(tmpdir(), 'rollback-forward-'));
  home = path.join(temp, 'fy-home');
  leadFolder = path.join(temp, 'pine-ridge');
  markers = path.join(temp, 'markers');
  for (const dir of [leadFolder, markers, path.join(temp, 'user-home')]) await mkdir(dir, { recursive: true });
  await plant();
  await boot('new');
  await turnWorkOn();
  for (const key of ['approved', 'pending'] as const) {
    const made = await fy(['task', 'new', '--kind', 'feature', '--title', TITLES[key], '--ask', `Please ${TITLES[key].toLowerCase()}.`, '--ask-source', 'https://example.test/pine-ledger', '--assignee', LEAD_NAME, '--json']);
    if (made.code !== 0) throw new Error(`fy task new answered ${String(made.code)}: ${made.err}${made.out}\n${logs.slice(-2000)}`);
    const found = /"id"\s*:\s*"(F\d+)"/u.exec(made.out) ?? /"id"\s*:\s*"([^"]+)"/u.exec(made.out);
    if (found?.[1] === undefined) throw new Error(`no task id in: ${made.out.slice(0, 600)}`);
    ids[key] = found[1];
  }
  await stop();
  await seedBoard();
  await boot('new');
}, 240_000);

afterAll(async () => {
  await stop();
  if (temp !== undefined) await rm(temp, { recursive: true, force: true });
});

suite('going back to 0cea98bb65 and forward again', () => {
  test('1. NEW: the lead starts two watches, the owner approves one; only that one runs; the pending one raises its item', async () => {
    await startWatch(ids.approved, marker('ran-approved'));
    await startWatch(ids.pending, marker('ran-pending'));
    for (const task of [ids.approved, ids.pending]) expect((await watchRow(task)).approval, `${task} starts waiting`).not.toBe('approved');
    digestApproved = (await watchRow(ids.approved)).digest;
    digestPending = (await watchRow(ids.pending)).digest;
    expect(digestApproved).toMatch(/^[0-9a-f]{16,}$/u);
    await ok(['watch', 'approve', ids.approved, '--digest', digestApproved]);
    expect((await watchRow(ids.approved)).approval).toBe('approved');
    // The approved watch runs, the pending one does not (the NEW build already keeps the line).
    await until('ran-approved', RAN_WITHIN_MS, async () => (existsSync(marker('ran-approved')) ? true : undefined));
    expect(existsSync(marker('ran-pending')), 'the pending watch ran in the NEW build').toBe(false);
    // The owner's item for B (raiseKey `loops.watch:<task>:<digest>`, raised by the reconcile within ~15 s) is the open item linked to B;
    // A's is closed by the approval. The agenda shows no raiseKey, so an item is told by the task it names.
    itemsBefore = await until('an open agenda item for the pending watch', 60_000, async () => {
      const items = await loopsItems();
      return items.some(i => i.includes(ids.pending)) ? items : undefined;
    });
    console.log(`step 1 recorded: approved digest ${digestApproved}, pending digest ${digestPending}, items ${itemsBefore.join(' | ')}`);
    expect(itemsBefore.length).toBeGreaterThanOrEqual(1);
  }, 240_000);

  test('2. OLD (0cea98bb65) on the same home: it starts, lists both watches, runs neither probe, leaves the same items', async () => {
    expect(itemsBefore.length, 'step 1 did not record its items').toBeGreaterThan(0);
    await stop();
    // A clean slate: only a probe the OLD build runs can make a marker from here on.
    await rm(marker('ran-approved'), { force: true });
    await rm(marker('ran-pending'), { force: true });
    await boot('old');
    for (const task of [ids.approved, ids.pending]) {
      const shown = await fy(['watch', 'show', task]);
      expect(shown.code, `old fy watch show ${task}: ${shown.err}${shown.out}`).toBe(0);
      expect(shown.out, `old build does not list ${task}`).toContain(task);
    }
    // Both watches are due while the old daemon is awake (every 30 s, observed for 50 s): neither may run.
    await Bun.sleep(OLD_OBSERVE_MS);
    expect(running).toBe('old');
    expect(child?.exitCode, `the old daemon died:\n${logs.slice(-2000)}`).toBeNull();
    expect(existsSync(marker('ran-approved')), 'the OLD build ran the approved watch it cannot recognise').toBe(false);
    expect(existsSync(marker('ran-pending')), 'the OLD build ran the pending watch').toBe(false);
    expect(await loopsItems(), 'the owner items changed under the OLD build').toEqual(itemsBefore);
  }, 240_000);

  test('3. NEW again: the approved watch runs again, the pending one does not, the same items, no second one', async () => {
    await stop();
    await rm(marker('ran-approved'), { force: true });
    await rm(marker('ran-pending'), { force: true });
    await boot('new');
    await until('ran-approved after going forward again', RAN_WITHIN_MS, async () => (existsSync(marker('ran-approved')) ? true : undefined));
    expect(existsSync(marker('ran-pending')), 'the pending watch ran after going forward').toBe(false);
    const approved = await watchRow(ids.approved);
    expect(approved.approval).toBe('approved');
    expect(approved.state).toBe('active');
    expect((await watchRow(ids.pending)).approval).not.toBe('approved');
    // Let the reconcile run more than once, then count: the same ids, each once.
    await Bun.sleep(20_000);
    const after = await loopsItems();
    expect(after).toEqual(itemsBefore);
    expect(new Set(after).size).toBe(after.length);
  }, 240_000);
});
