import { afterAll, describe, expect, test } from 'bun:test';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import asksDaemon from '@ferretry/core-asks/daemon';
import { AgendaContext, type AgendaFerretsContext, type AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import type { Admission, ApiRequest, StateFileDef } from '@ferretry/kernel/contract';
import { bunWorkers, state, systemClock, workersFor } from '@ferretry/kernel/host';
import { type DaemonImplementation, definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import type { DrivenClock, TestHost } from '@ferretry/kernel/testing';
import { testHost } from '@ferretry/kernel/testing';
import { instantFromEpochMs } from '@ferretry/std';
import { callProblems, holdProblems, percentileOf } from '@ferretry/std/testing/gaps';
import { BoardDbFile } from '../../../contract/board-db.ts';
import { CardSchema, type LaneSet, type Task } from '../../../contract/index.ts';
import { lazyBoardDb } from '../../../daemon/adapters/store/lazy-db.ts';
import { SqliteTaskStore } from '../../../daemon/adapters/store/sqlite-task-store.ts';
import { taskCategory } from '../../../daemon/lib/board/index.ts';
import { KeyedSerial } from '../../../daemon/lib/lanes/index.ts';
import boardDaemon from '../../../daemon/index.ts';
import { boardTask, ferretActor, PROJECT, templateLanes } from '../../support/board.ts';
import { answer, prNode } from '../../unit/github/support.ts';
import { CallCounter, hold, type Measured, measure, type Probe } from './loop-measure.ts';

/**
 * THE BOARD SCALE BENCH (card F8127, BEFORE): what Board, its GitHub watcher and Asks (the agenda) cost the daemon's MAIN thread
 * on a board the size of the owner's v4 board (8,400 tasks: 7,400 closed or merged, ~1,000 open, ~40 with a live PR) and an agenda
 * with a long closed history, measured against the v4 owner-scale failures: per-tick task scans, the watcher polling over closed
 * tasks, per-request full reads, agenda history re-reads, write amplification and memory per task. It changes no product code: it
 * MEASURES, and the gates below judge the numbers (the ones the code now meets are ON; see GATES).
 *
 * Everything is SYNTHETIC and lives under `mkdtemp(os.tmpdir())` (removed in `afterAll`); no real task, agenda or `~/.ferretry*` is
 * read. Board and Asks are the REAL daemon halves on the test host, each over the kernel's REAL disk state port (so every file
 * call the daemon makes is counted, reads and writes apart), with a fake Ferrets roster, a fake `gh` and `git` (no network, no
 * process), driven in process on a REAL clock, so the 60 s sweep, the 30 s GitHub watch and Asks' own sweeps run as in production.
 *
 *   FY_BENCH_TASKS    tasks on the board (default 840, the CI size; the owner's size is 8,400)
 *   FY_BENCH_LEDGERS  ferrets with an agenda, each at the closed-history cap (default 400 when FY_BENCH_TASKS is given, else 40)
 *   FY_BENCH_RESULTS  a file to write the results table to (markdown)
 *
 *   FY_BENCH_TASKS=8400 nice -n 10 bun test --config=bunfig.perf.toml --timeout 3600000 packages/plugins/board/tests/perf/scale/board-scale.perf.test.ts
 */

const MANUAL = process.env.FY_BENCH_TASKS !== undefined;
const TASKS = Number(process.env.FY_BENCH_TASKS ?? 840);
const LEDGERS = Number(process.env.FY_BENCH_LEDGERS ?? (MANUAL ? 400 : 40));
const RESULTS = process.env.FY_BENCH_RESULTS;
/** The owner's shape, as fractions of the board: 7,400 of 8,400 are closed or merged; ~40 carry a live PR. */
const OPEN = Math.round(TASKS * (1_000 / 8_400));
const LIVE_PRS = Math.max(1, Math.round(TASKS * (40 / 8_400)));
/** Of the finished tasks, how many still sit in a shipped or to-test lane (merged / released, the owner not yet testing). */
const SHIPPED = Math.round(TASKS * (400 / 8_400));
const HISTORY = 12;
/** Ferrets on the roster (Ferrets keeps every one live: the session archive is off by default). */
const FERRETS = Math.max(50, Math.round(TASKS * (2_000 / 8_400)));
/** Open asks on each agenda, beside its closed history (Asks keeps at most 100 closed: `MAX_AGENDA_RESOLUTIONS`). */
const OPEN_PER_LEDGER = 2;
const CHANGES = MANUAL ? 5 : 2;
/** 100 is the cap; the CI size keeps 30 so the perf job stays short (building an agenda at the cap costs minutes today). */
const CLOSED_PER_LEDGER = MANUAL ? 100 : 30;
/** Moves timed in a row (each one today waits on the assignee's agenda write). */
const MOVES = MANUAL ? 20 : 6;
const REPO = 'bench-owner/bench-repo';
/** The route probed every 100 ms while a window is open: every route is served by the same main-thread loop. */
const BYSTANDER = 'GET /v1/board/tasks/:taskId (open)';
/** Once a second, as an open board page polls; faster would make the probe the load (one GET reads every agenda). */
const BYSTANDER_MS = 1_000;
const MACHINE_ID = 'fy_daemon_bench000000000000000000000000000000000000';

/**
 * THE GATES, as numbers (`undefined` is off). The targets are the owner's budgets (card F8160, never-block §1.2): idle main thread
 * < 5 %, no loop stall over 50 ms, a one-task GET p99 ≤ 50 ms, ≤ 1 GiB RSS. A gate is ON only where the owner-scale AFTER run
 * (RESULTS.md) meets it; a gate that is still missed stays OFF here, with its gap in RESULTS.md, and is never loosened.
 *
 * ON (met at 8,400 and at 10,000 tasks):
 *  - `getBudgetMs` 50: judged (p90 within it, no read at 10x it; the p99 is only reported) on an OWNER-SCALE run only (`FY_BENCH_TASKS`). At the CI size (840 tasks, 40 agendas) a GET took p99
 *    31 ms on the code before board A (da16832e1b), under 50, so a timing gate there could never fail; and p99 of 100 reads is the
 *    slowest one, which is warm-up noise on a shared runner.
 *  - `getFsReadsPerOpMax` 10: the deterministic form of the same claim, judged at EVERY size. A one-task GET read EVERY agenda
 *    (164 file reads at 40 agendas, 1,604 at 400) before board A, and reads 2 now, whatever the number of agendas. RED on da16832e1b.
 *  - `idleMainBusyPctMax` 5, judged at EVERY size: the steady share of the 60 s sweep and the 30 s GitHub watch. Each job's first
 *    tick is a one-time catch-up (the watch reconciles every task it has not seen: 440 writes at 8,400 tasks) and is reported
 *    apart; the share was 81.8 % only because that first tick was averaged into the 30 s cadence (bs-K, RESULTS.md).
 *
 * OFF, and why (owner scale, AFTER fixes A, B, C, D, J; RESULTS.md has the table):
 *  - `idleStallBudgetMs` 50: the worst stall in the timer window measured 234 ms at 8,400 tasks (166 ms at 10,000): the gate job's first
 *    tick (16 s of main CPU) and the watch. After bs-L (a task write reads only the ledgers that changed) the timer window still
 *    measured 158 ms at 8,400 and 223 ms at 10,000: the gate job's first tick (16.8 s of main CPU, the boot backfill) is what is left.
 *    After bs-M (the backfill yields, and a new ask archive is made in three turns of the loop) the stalls over 40 ms in the first tick
 *    fell from ~460 to 4-5 per run, but the timer window still measured 179 ms at 8,400 and 191 ms at 10,000: ONE major garbage
 *    collection (heap 338 -> 201 MB, 172 ms in the stall probe) per first tick. A GC pause is not a slice of code the Board can split.
 */
const GATES: {
  readonly idleMainBusyPctMax: number | undefined;
  readonly idleStallBudgetMs: number | undefined;
  readonly getBudgetMs: number | undefined;
  readonly getFsReadsPerOpMax: number | undefined;
  readonly rssMbMax: number | undefined;
} = {
  idleMainBusyPctMax: 5,
  idleStallBudgetMs: undefined,
  getBudgetMs: 50,
  getFsReadsPerOpMax: 10,
  rssMbMax: undefined,
};

/** A clock on real time, so a timer waits as long as it says. Its timers are held until `arm`, so the boot's jobs wait for the bench. */
class RealClock implements DrivenClock {
  #armed = false;
  readonly #held: (() => void)[] = [];
  readonly #cancels = new Set<() => void>();
  /** Called when a long sleep (the GitHub watch's wait between ticks) starts and ends, so a tick is measured from its edges. */
  onLongSleep: ((edge: 'start' | 'end') => void) | undefined;
  now = () => instantFromEpochMs(Date.now());
  nowMs = () => Date.now();
  #schedule(start: () => () => void): () => void {
    if (this.#armed) return this.#keep(start());
    let cancel = (): void => undefined;
    let cancelled = false;
    this.#held.push(() => {
      if (!cancelled) cancel = this.#keep(start());
    });
    return () => {
      cancelled = true;
      cancel();
    };
  }
  #keep(cancel: () => void): () => void {
    this.#cancels.add(cancel);
    return () => {
      cancel();
      this.#cancels.delete(cancel);
    };
  }
  after = (delay: number, fn: () => void) =>
    this.#schedule(() => {
      const timer = setTimeout(fn, Number(delay));
      return () => clearTimeout(timer);
    });
  every = (interval: number, fn: () => void) =>
    this.#schedule(() => {
      const timer = setInterval(fn, Number(interval));
      return () => clearInterval(timer);
    });
  /** A long sleep (the GitHub watch's 20-30 s between ticks) waits this share of its delay, so a window holds several ticks. */
  longSleepScale = 1;
  /** Once set, a long sleep never ends: the watch stops ticking (the test host offers no stop for one job). */
  frozen = false;
  sleep = async (delay: number, signal?: AbortSignal): Promise<void> => {
    // Only the watch's own waits (20-30 s): the planner's 2 s kick window (Work E6) once read as a tick that never ran.
    const long = Number(delay) >= 10_000;
    if (long) this.onLongSleep?.('start');
    if (long && this.frozen) return await new Promise<void>(() => undefined);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, long ? Number(delay) * this.longSleepScale : Number(delay));
      signal?.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(signal.reason);
      });
    });
    if (long) this.onLongSleep?.('end');
  };
  advance = async (): Promise<void> => undefined;
  pending = (): number => this.#cancels.size;
  arm(): void {
    this.#armed = true;
    for (const start of this.#held.splice(0)) start();
  }
  stop(): void {
    for (const cancel of [...this.#cancels]) cancel();
    this.#cancels.clear();
  }
}

/** Admits every call, standing the caller in Gate's own fields: the owner unless `x-bench-ferret` names a ferret. */
const gate: Admission = {
  admit: input => {
    const ferret = input.request.headers.get('x-bench-ferret');
    const standing =
      ferret === undefined
        ? { actor: 'admin-cli', credential: { kind: 'authenticated', tokenClass: 'admin' } }
        : { actor: `ferret:${ferret}`, credential: { kind: 'authenticated', tokenClass: 'ferret', ferret } };
    return { outcome: 'admitted', standing, actor: ferret === undefined ? 'owner-tools' : 'ferret' } as never;
  },
  admitMember: () => {
    throw new Error('no member routes here');
  },
  readmit: (_request: ApiRequest) => true,
  inventory: (_request, entries) => entries,
};

/** Ferrets' half of `agenda.context` over the fake roster: who exists, and every one a lead. */
const benchFerretsContext = (ferrets: FakeFerrets): AgendaFerretsContext => ({
  has: async id => (await ferrets.get(id as FerretId)) !== undefined,
  leadOf: async () => undefined,
  addressOf: async id => id,
  get: async id => {
    const found = await ferrets.get(id as FerretId);
    return found === undefined ? undefined : { id, mode: 'auto', updatedAt: found.stateAt, live: true };
  },
  all: async () => (await ferrets.list()).map(each => each.id),
});

const ferretIdOf = (n: number): FerretId => `m${String(1_000_000 + n)}-0123abcd` as FerretId;

interface Spawns {
  gh: number;
  git: number;
}

interface World {
  readonly parent: string;
  readonly home: string;
  readonly host: TestHost;
  readonly clock: RealClock;
  readonly fsCalls: CallCounter;
  readonly asks: AsksApiV2;
  readonly spawns: Spawns;
  readonly openId: string;
  readonly closedId: string;
  readonly moveId: string;
  readonly lead: FerretId;
  readonly ferrets: FakeFerrets;
  readonly laneIds: {
    readonly backlog: string;
    readonly active: string;
    readonly shipped: string;
    readonly closed: string;
  };
  readonly cardBytes: number;
  readonly ledgerBytes: number;
  readonly watchTicks: Tick[];
  /** Starts metering a stretch; the returned function ends it. */
  readonly meter: () => () => Tick;
}

/** One run of a job: its wall time, the main-thread CPU it spanned, and the file calls inside it. */
interface Tick {
  readonly wallMs: number;
  readonly mainMs: number | undefined;
  readonly reads: number;
  readonly writes: number;
}

/** File calls that change the disk, as the kernel's `HostFs` names them. */
const WRITE_CALLS = new Set([
  'writeNew',
  'link',
  'mkdir',
  'symlink',
  'unlink',
  'rmdir',
  'rename',
  'writeText',
  'writeBytes',
  'appendText',
  'append',
  'chmod',
  'fsync',
  'syncDirectory',
  'truncate',
  'replace',
  'writeAtomic',
  // Asks' version archives are SQLite files outside the file port: each one opened to record a version is one SQLite write.
  'sqlite.ensureDirectory',
]);
const isWrite = (name: string): boolean => WRITE_CALLS.has(name.slice(name.indexOf('.') + 1));
const isCounted = (name: string): boolean => !name.includes('.sqlite.') || isWrite(name);
const sumOf = (counts: ReadonlyMap<string, number> | Readonly<Record<string, number>>, write: boolean): number =>
  [...(counts instanceof Map ? counts : Object.entries(counts))].reduce(
    (sum, [name, count]) =>
      isCounted(name as string) && isWrite(name as string) === write ? sum + (count as number) : sum,
    0,
  );

function mainThreadCpuMs(): number | undefined {
  try {
    const text = require('node:fs').readFileSync('/proc/thread-self/stat', 'utf8') as string;
    const fields = text.slice(text.lastIndexOf(')') + 2).split(' ');
    return ((Number(fields[11]) + Number(fields[12])) * 1000) / 100;
  } catch {
    return undefined;
  }
}

const laneOfCategory = (lanes: LaneSet, category: string, nth = 0): string => {
  const found =
    lanes.lanes.filter(lane => lane.category === category)[nth] ?? lanes.lanes.find(l => l.category === category);
  if (found === undefined) throw new Error(`the lane set has no ${category} lane`);
  return found.id;
};

/** A task's history: created, then progress notes and moves, as a worked task accrues. */
const historyOf = (id: string, laneId: string, at: string) =>
  Array.from({ length: HISTORY }, (_, seq) =>
    seq === 0
      ? { seq: 1, at, actor: ferretActor('lead'), type: 'created' as const, laneId }
      : {
          seq: seq + 1,
          at,
          actor: ferretActor('lead'),
          type: 'note' as const,
          text: `progress ${String(seq)} on ${id}: ${'the work moved on; the PR is up and CI is running. '.repeat(3)}`,
        },
  );

/** Plants the synthetic board: `TASKS` task files and the project's lanes, written as the state port writes them. */
async function plantBoard(
  home: string,
  lanes: LaneSet,
  ids: World['laneIds'],
): Promise<{ bytes: number; open: string; closed: string; move: string }> {
  await mkdir(join(home, 'state', 'board', 'boards'), { recursive: true });
  // The cards are rows of `board.sqlite` on a worker: written through the real store, then the seeding worker is closed.
  const seedPort = state.createStatePort({
    home,
    pluginId: 'board',
    files: [BoardDbFile as unknown as StateFileDef],
    fs: state.createNodeHostFs(),
  });
  const seedDb = lazyBoardDb({
    workers: workersFor(bunWorkers(), () => (def, name) => seedPort.sqliteGrant(def, name)),
    clock: systemClock(),
  });
  const seedStore = new SqliteTaskStore({
    db: seedDb,
    serial: new KeyedSerial(),
    diagnostics: { warn: () => undefined },
    machineId: () => MACHINE_ID,
    now: () => new Date().toISOString(),
    categoryOf: async task => taskCategory(task, new Map([[PROJECT, lanes]])),
  });
  await writeFile(
    join(home, 'state', 'board', 'boards', `${PROJECT}.json`),
    JSON.stringify(
      {
        format: 1,
        project: PROJECT,
        switch: { projectId: PROJECT, on: true, setBy: 'owner', setAt: null },
        laneSet: lanes,
      },
      null,
      2,
    ),
  );
  const at = new Date(Date.now() - 3 * 86_400_000).toISOString();
  let bytes = 0;
  let first: { open?: string; closed?: string; move?: string } = {};
  const closedCount = TASKS - OPEN;
  for (let n = 0; n < TASKS; n += 1) {
    const id = `F${String(n + 1)}`;
    const isOpen = n >= closedCount;
    const openIndex = n - closedCount;
    const live = isOpen && openIndex < LIVE_PRS;
    const shipped = !isOpen && n < SHIPPED;
    const laneId = isOpen
      ? live
        ? ids.active
        : openIndex % 3 === 0
          ? ids.backlog
          : ids.active
      : shipped
        ? ids.shipped
        : ids.closed;
    // Open tasks are spread over ~70 % as many ferrets, so most assignees hold exactly one (what the watcher looks at per task).
    const assignee = isOpen ? ferretIdOf(Math.floor(openIndex * 0.7)) : ferretIdOf(n % FERRETS);
    const number = 10_000 + n;
    const task: Task = boardTask({
      id: id as Task['id'],
      machineId: MACHINE_ID,
      projectId: PROJECT,
      laneId,
      workflow: 'quick',
      title: `Scale task ${id}`,
      summary: 'A synthetic task for the scale bench.',
      ask: { text: `Do synthetic work item ${id}. ${'Context the owner wrote. '.repeat(6)}`, source: 'owner' },
      brief: 'Synthetic brief. '.repeat(10),
      owner: 'lead',
      assignee,
      createdAt: at,
      history: historyOf(id, laneId, at),
      links: {
        prs:
          live || !isOpen
            ? [
                {
                  url: `https://github.com/${REPO}/pull/${String(number)}`,
                  number,
                  repo: REPO,
                  state: live ? 'open' : 'merged',
                  draft: false,
                  checks: live ? 'pending' : 'passing',
                  mergedAt: live ? null : at,
                  mergeSha: live ? null : 'a'.repeat(40),
                  releasedIn: live ? null : { version: '4.200.0', tag: 'v4.200.0', at },
                  polledAt: at,
                  createdAt: at,
                },
              ]
            : [],
        branch: isOpen ? `feat/synthetic-${String(n)}` : null,
        commits: [],
        docs: [],
      },
    } as Partial<Task>);
    const parsed = CardSchema.safeParse(task);
    if (!parsed.success) throw new Error(`synthetic task ${id} is not a task: ${parsed.error.message}`);
    bytes += JSON.stringify(parsed.data).length;
    await seedStore.write(parsed.data.id, async () => ({ task: parsed.data, result: null }));
    if (isOpen && !live && first.open === undefined) first = { ...first, open: id };
    if (!isOpen && !shipped && first.closed === undefined) first = { ...first, closed: id };
    if (isOpen && openIndex % 3 === 0 && !live && openIndex > 3 && first.move === undefined)
      first = { ...first, move: id };
  }
  await seedDb.close();
  return { bytes, open: first.open as string, closed: first.closed as string, move: first.move as string };
}

/** The plugins over the kernel's REAL disk state port in `home`, every file call counted by name. */
// biome-ignore lint/suspicious/noExplicitAny: any plugin's half, as the test host takes it
const onDisk = <T extends DaemonImplementation<any>>(
  plugin: T,
  home: string,
  counter: CallCounter,
  extra: (ctx: Record<string, unknown>) => void = () => undefined,
): T =>
  ({
    ...plugin,
    build: (ctx: { kernel: Record<string, unknown> }) => {
      const port = state.createStatePort({
        home,
        pluginId: plugin.manifest.id,
        files: (plugin.manifest.data?.state ?? []) as readonly StateFileDef[],
        fs: counter.wrap(state.createNodeHostFs(), `${plugin.manifest.id}.`),
        sqliteFiles: counter.wrap({ ...state.nodeSqliteFiles }, `${plugin.manifest.id}.sqlite.`),
      });
      const kernel = { ...ctx.kernel, state: port };
      const given = { ...(ctx as object), kernel } as Record<string, unknown>;
      extra(given);
      return (plugin.build as (ctx: unknown) => unknown)(given);
    },
  }) as T;

async function boot(): Promise<World> {
  const parent = await mkdtemp(join(tmpdir(), 'fy-board-scale-'));
  try {
    return await bootIn(parent);
  } catch (error) {
    await rm(parent, { recursive: true, force: true });
    throw error;
  }
}

async function bootIn(parent: string): Promise<World> {
  const home = join(parent, 'home');
  const lanes = templateLanes(PROJECT, 'pr-release-verify');
  const laneIds = {
    backlog: laneOfCategory(lanes, 'backlog'),
    active: laneOfCategory(lanes, 'active'),
    shipped: laneOfCategory(lanes, 'shipped'),
    closed: laneOfCategory(lanes, 'closed'),
  };
  const planted = await plantBoard(home, lanes, laneIds);
  const ferrets = new FakeFerrets();
  for (let n = 0; n < FERRETS; n += 1)
    ferrets.add({
      id: ferretIdOf(n),
      state: n % 20 === 0 ? 'working' : 'idle',
      folder: join(parent, 'work', String(n)),
    });
  const lead = ferretIdOf(0);
  const fsCalls = new CallCounter();
  const spawns: Spawns = { gh: 0, git: 0 };
  const clock = new RealClock();
  const watchTicks: Tick[] = [];
  let captured: AsksApiV2 | undefined;
  // A tick of a job is measured from its own edges: the sweep's run, and the GitHub watch between two of its long sleeps.
  const meter = () => {
    const wall = performance.now();
    const main = mainThreadCpuMs();
    const calls = fsCalls.snapshot();
    return (): Tick => {
      const now = fsCalls.snapshot();
      const delta = new Map([...now].map(([name, count]) => [name, count - (calls.get(name) ?? 0)]));
      const mainEnd = mainThreadCpuMs();
      return {
        wallMs: performance.now() - wall,
        mainMs: main === undefined || mainEnd === undefined ? undefined : mainEnd - main,
        reads: sumOf(delta, false),
        writes: sumOf(delta, true),
      };
    };
  };
  let watchOpen: (() => Tick) | undefined;
  clock.onLongSleep = edge => {
    if (edge === 'end') watchOpen = meter();
    else if (watchOpen !== undefined) {
      watchTicks.push(watchOpen());
      watchOpen = undefined;
    }
  };
  const board = onDisk(boardDaemon, home, fsCalls, ctx => {
    const kernel = ctx.kernel as Record<string, unknown> & {
      jobs: { add: (job: { id: string; run: (s: AbortSignal) => Promise<void> }) => void };
    };
    captured = (ctx.needs as { asks: AsksApiV2 }).asks;
    const port = kernel.state as { sqliteGrant(def: StateFileDef, name?: string): { path: string; label: string } };
    ctx.kernel = {
      ...kernel,
      workers: workersFor(bunWorkers(), () => (def, name) => port.sqliteGrant(def, name)),
      identity: { daemonId: MACHINE_ID, daemonName: 'bench' },
      jobs: {
        ...kernel.jobs,
        add: (job: { id: string; run: (s: AbortSignal) => Promise<void> }) => kernel.jobs.add(job),
      },
    };
  });
  const asks = onDisk(asksDaemon, home, fsCalls);
  const standIn = implementDaemon(
    definePlugin({
      // The hook's only taker is Ferrets, so the stand-in holds its id; the Ferrets PORT is still the fake roster.
      id: 'ferrets',
      title: 'Ferrets agenda context (bench)',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: AgendaContext, key: 'ferrets' }] },
    }),
    { build: () => ({ hooks: { 'agenda.context:ferrets': benchFerretsContext(ferrets) } }) },
  );
  // The agendas: one ledger made through Asks itself (raise, then close, to the closed-history cap), copied to every ferret.
  const host = await testHost({
    plugins: [asks, standIn, board],
    fakes: { ferrets, gate: new FakeGate() },
    gate,
    clock,
    spawn: (program, args) => {
      if (program === 'gh') {
        spawns.gh += 1;
        const query = args.find(arg => arg.startsWith('query=')) ?? '';
        const prs = [...query.matchAll(/p(\d+): pullRequest\(/gu)].map(match => Number(match[1]));
        const branches = [...query.matchAll(/b(\d+): pullRequests\(/gu)].map(() => []);
        return {
          exitCode: 0,
          signal: null,
          stdout: answer({
            prs: Object.fromEntries(
              prs.map(number => [
                number,
                prNode(number, { repo: REPO, head: `feat/synthetic-${String(number - 10_000)}` }),
              ]),
            ),
            branches,
            releases: [],
          }),
          stderr: '',
        } as never;
      }
      if (program === 'git') {
        spawns.git += 1;
        const out = args.includes('get-url')
          ? `https://github.com/${REPO}.git\n`
          : `refs/heads/feat/synthetic-${String(spawns.git)}\n`;
        return { exitCode: 0, signal: null, stdout: out, stderr: '' } as never;
      }
      return { exitCode: 1, signal: null, stdout: '', stderr: `${program} is not faked` } as never;
    },
  });
  const api = captured;
  if (api === undefined) throw new Error('Board was not handed the Asks port');
  const ledgerBytes = 0;
  // One lead's agenda at the closed-history cap, as Asks v2 holds it (machine-wide ids; the v1 per-ferret ledger files are gone,
  // so there is no ledger to copy for the other ferrets: A1 reshapes the roll-up scenarios).
  if (LEDGERS > 0) {
    for (let n = 0; n < CLOSED_PER_LEDGER + OPEN_PER_LEDGER; n += 1) {
      const ref = await api.raise(
        {
          kind: 'yesno',
          title: `Synthetic question ${String(n)}: ship the scale fix?`,
          why: `The synthetic work waits on this answer. ${'More words the ferret wrote. '.repeat(8)}`,
          about: { kind: 'ferret', ref: lead },
          raisedBy: 'daemon',
        },
        { requestId: `bench-${String(n)}`, raiseKey: `bench.${String(n)}` },
      );
      if (n < CLOSED_PER_LEDGER)
        await api.close(ref, { reason: 'withdrawn' }, { requestId: `bench-close-${String(n)}` });
    }
  }
  void cp;
  return {
    parent,
    home,
    host,
    clock,
    fsCalls,
    asks: api,
    spawns,
    openId: planted.open,
    closedId: planted.closed,
    moveId: planted.move,
    lead,
    ferrets,
    laneIds,
    cardBytes: planted.bytes,
    ledgerBytes,
    watchTicks,
    meter,
  };
}

interface Row {
  readonly scenario: string;
  readonly measured: Measured;
  readonly note?: string;
}
const rows: Row[] = [];
const notes: string[] = [];
let world: World | undefined;
/** The idle main-thread share calculated from the ticks (C), for the gate. */
let idleShare: number | undefined;

afterAll(async () => {
  if (world !== undefined) {
    world.clock.stop();
    await rm(world.parent, { recursive: true, force: true });
  }
  report();
});

const ms = (value: number): string => (value >= 100 ? value.toFixed(0) : value.toFixed(1));
const n0 = (value: number): string => Math.round(value).toLocaleString('en-US');

function report(): void {
  const header = [
    '| # | Scenario | secs | main busy % | stall p50 / p99 / max ms | route p50 / p99 / max ms (n) | bystander GET p50 / p99 ms (n) | RSS start / peak / end MB | fs reads / writes (per op) |',
    '|---|---|---|---|---|---|---|---|---|',
  ];
  const lines = rows.map((row, index) => {
    const m = row.measured;
    const bystander = m.latency[BYSTANDER];
    const route = Object.entries(m.latency).find(([name]) => name !== BYSTANDER)?.[1];
    const reads = sumOf(m.fsCalls, false);
    const writes = sumOf(m.fsCalls, true);
    const ops = route?.count ?? 0;
    const per = ops > 0 ? ` (${n0(reads / ops)} / ${(writes / ops).toFixed(1)})` : '';
    return `| ${String(index + 1)} | ${row.scenario} | ${String(m.seconds)} | ${m.mainBusyPct === undefined ? 'not measured' : String(m.mainBusyPct)} | ${ms(m.stall.p50)} / ${ms(m.stall.p99)} / ${ms(m.stall.max)} | ${route === undefined || route.count === 0 ? '-' : `${ms(route.p50)} / ${ms(route.p99)} / ${ms(route.max)} (${String(route.count)})`} | ${bystander === undefined ? '-' : `${ms(bystander.p50)} / ${ms(bystander.p99)} (${String(bystander.count)})`} | ${String(m.rssMb.start)} / ${String(m.rssMb.peak)} / ${String(m.rssMb.end)} | ${n0(reads)} / ${n0(writes)}${per} |`;
  });
  const text = [
    `Tasks: ${n0(TASKS)} (synthetic: ${n0(TASKS - OPEN)} finished, of them ${n0(SHIPPED)} still in a shipped lane; ${n0(OPEN)} open, ${n0(LIVE_PRS)} with a live PR). Agendas: ${n0(LEDGERS)} ferrets × (${String(CLOSED_PER_LEDGER)} closed + ${String(OPEN_PER_LEDGER)} open). Roster: ${n0(FERRETS)} ferrets.`,
    '',
    ...header,
    ...lines,
    '',
    ...rows.filter(row => row.note !== undefined).map(row => `- **${row.scenario}**: ${row.note as string}`),
    ...notes.map(note => `- ${note}`),
  ].join('\n');
  console.log(`\n${text}\n`);
  if (RESULTS !== undefined) void Bun.write(RESULTS, `${text}\n`);
}

const tickLine = (label: string, ticks: readonly Tick[]): string => {
  if (ticks.length === 0) return `${label}: no tick ran in the window`;
  const avg = (pick: (tick: Tick) => number) => ticks.reduce((sum, tick) => sum + pick(tick), 0) / ticks.length;
  const main = ticks.every(tick => tick.mainMs !== undefined)
    ? `${ms(avg(tick => tick.mainMs as number))} ms main-thread CPU`
    : 'main CPU not measured';
  return `${label}: ${String(ticks.length)} tick(s); per tick ${ms(avg(tick => tick.wallMs))} ms wall, ${main}, ${n0(avg(tick => tick.reads))} fs reads, ${avg(tick => tick.writes).toFixed(1)} fs writes`;
};

const bystanderOf = (w: World): Probe => ({
  name: BYSTANDER,
  everyMs: BYSTANDER_MS,
  run: async () => await w.host.request('GET', `/v1/board/tasks/${w.openId}`),
});

/** Runs `op` `times` in a row, each timed. */
const repeated = async (w: World, name: string, times: number, op: (index: number) => Promise<unknown>) => {
  let index = 0;
  const latencies: number[] = [];
  const { measured } = await measure(
    async () => {
      for (; index < times; index += 1) {
        const started = performance.now();
        await op(index);
        latencies.push(performance.now() - started);
      }
    },
    { counters: [w.fsCalls] },
  );
  return {
    ...measured,
    latency: {
      ...measured.latency,
      [name]: {
        count: latencies.length,
        p50: percentileOf(latencies, 0.5),
        p90: percentileOf(latencies, 0.9),
        p99: percentileOf(latencies, 0.99),
        max: Math.max(0, ...latencies),
        samples: latencies,
      },
    },
  } satisfies Measured;
};

const ok = async (response: Promise<{ status: number; body: string }>) => {
  const answered = await response;
  expect(answered.status, answered.body.slice(0, 400)).toBe(200);
  return answered;
};

describe(`Board, the GitHub watch and the agenda on a ${String(TASKS)}-task synthetic board`, () => {
  test('1. boot: the first read loads every task', async () => {
    world = await boot();
    const w = world;
    notes.push(
      `Task files: ${n0(TASKS)}, ${(w.cardBytes / 1024 / 1024).toFixed(1)} MiB on disk (${n0(w.cardBytes / TASKS)} bytes each). One agenda ledger at the cap: ${n0(w.ledgerBytes)} bytes; ${n0(LEDGERS)} of them.`,
    );
    const measured = await repeated(w, 'GET /v1/board/tasks/:taskId (first, cold)', 1, async () => {
      await ok(w.host.request('GET', `/v1/board/tasks/${w.openId}`));
    });
    rows.push({ scenario: 'first read after boot (loads every task file)', measured });
  }, 1_800_000);

  test('2. one task, read 100 times (open task, then a closed one)', async () => {
    const w = world as World;
    const open = await repeated(w, 'GET /v1/board/tasks/:taskId', 100, async () => {
      await ok(w.host.request('GET', `/v1/board/tasks/${w.openId}`));
    });
    rows.push({ scenario: 'GET one OPEN task ×100', measured: open });
    const closed = await repeated(w, 'GET /v1/board/tasks/:taskId', 100, async () => {
      await ok(w.host.request('GET', `/v1/board/tasks/${w.closedId}`));
    });
    rows.push({ scenario: 'GET one CLOSED task ×100', measured: closed });
    const page = await repeated(w, 'GET /v1/board/tasks', 20, async () => {
      await ok(w.host.request('GET', '/v1/board/tasks', { query: { project: PROJECT } }));
    });
    rows.push({ scenario: 'GET the board (open tasks, one page) ×20', measured: page });
    expectGates({ get: open });
  }, 1_800_000);

  test('3. the agenda: the roll-up (every ferret’s board) and one lead’s board', async () => {
    const w = world as World;
    const rollup = await repeated(w, 'asks.find({in: machine}) (the Inbox roll-up)', 20, async () => {
      const page = await w.asks.find({ in: 'machine', state: ['open'], limit: 200 });
      if (LEDGERS > 0) expect(page.rows.length).toBeGreaterThan(0);
    });
    rows.push({ scenario: 'agenda roll-up: the machine’s open asks, one page ×20', measured: rollup });
    const one = await repeated(w, 'GET /v1/ferrets/:ferretId/agenda', 20, async () => {
      await ok(w.host.request('GET', `/v1/ferrets/${w.lead}/agenda`));
    });
    rows.push({
      scenario: `GET one lead’s agenda (${String(CLOSED_PER_LEDGER)} closed + ${String(OPEN_PER_LEDGER)} open) ×20`,
      measured: one,
    });
    const answers = await repeated(w, 'asks.answers({})', 20, async () => {
      await w.asks.answers({});
    });
    rows.push({ scenario: 'asks.answers — what every gate sweep reads ×20', measured: answers });
  }, 1_800_000);

  test('4. a task move (open → active lane and back)', async () => {
    const w = world as World;
    const moves = await repeated(w, 'POST /v1/board/tasks/:taskId (move)', MOVES, async index => {
      const to = index % 2 === 0 ? w.laneIds.active : w.laneIds.backlog;
      await ok(
        w.host.request('POST', `/v1/board/tasks/${w.moveId}`, {
          body: { action: 'move', to, ...(index % 2 === 0 ? {} : { reason: 'synthetic move back' }) },
        }),
      );
    });
    rows.push({ scenario: `move one task ×${String(MOVES)}`, measured: moves });
    // An agenda change on a ferret whose agenda holds the closed-history cap: a raise, then its close (the assignee's agenda,
    // which is what a move or a gate writes). Each is timed alone, with the SQLite version archives it opened.
    const before = w.fsCalls.snapshot().get('asks.sqlite.ensureDirectory') ?? 0;
    const changes = await repeated(w, 'asks.raise + asks.close on a full agenda', CHANGES, async index => {
      const ref = await w.asks.raise(
        {
          kind: 'yesno',
          title: `Synthetic change ${String(index)}`,
          why: 'The bench changes a full agenda.',
          about: { kind: 'ferret', ref: w.lead },
          raisedBy: 'daemon',
        },
        { requestId: `bench-change-${String(index)}`, raiseKey: `bench.change.${String(index)}` },
      );
      await w.asks.close(ref, { reason: 'withdrawn' }, { requestId: `bench-change-close-${String(index)}` });
    });
    const opened = (w.fsCalls.snapshot().get('asks.sqlite.ensureDirectory') ?? 0) - before;
    rows.push({
      scenario: `one agenda change (raise + close) on an agenda holding ${String(CLOSED_PER_LEDGER)} closed ×${String(CHANGES)}`,
      measured: changes,
      note: `${(opened / CHANGES).toFixed(0)} SQLite version archives opened per raise + close (2 changes)`,
    });
  }, 1_800_000);

  test('5. timers: each job tick, and the idle cost at their real cadence (C)', async () => {
    const w = world as World;
    // The test host runs a job only when asked (`runJob`): each tick is run and metered alone, then the idle main-thread
    // share is CALCULATED from the per-tick CPU and each job's real period (C), with no client polling.
    const ticks: { id: string; everyS: number | undefined; tick: Tick }[] = [];
    const once = async (id: string, everyS: number | undefined) => {
      const done = w.meter();
      await w.host.runJob(id);
      ticks.push({ id, everyS, tick: done() });
    };
    const spawnsBefore = { ...w.spawns };
    let sweepSpawns = spawnsBefore;
    const { measured } = await measure(
      async () => {
        for (const [id, everyS] of [
          ['recover', undefined],
          ['board-gates', undefined],
          ['board-gates', undefined],
          ['board-unfiled-refile', undefined],
          ['board-sweep', 60],
          ['board-sweep', 60],
          ['changes', undefined],
          ['wake', undefined],
          ['resurface', undefined],
        ] as const) {
          if (w.host.jobIds().includes(id)) await once(id, everyS);
        }
        sweepSpawns = { ...w.spawns };
        // The GitHub watch is one long job: its waits are shortened (×0.05) so three ticks run, each metered between two waits.
        w.watchTicks.length = 0;
        w.clock.longSleepScale = 0.05;
        void w.host.runJob('board-github-watch').catch(() => undefined);
        const deadline = Date.now() + 20 * 60_000;
        while (w.watchTicks.length < 3 && Date.now() < deadline) await hold(200);
        w.clock.frozen = true;
      },
      { probes: [bystanderOf(w)], counters: [w.fsCalls] },
    );
    for (const tick of w.watchTicks) ticks.push({ id: 'board-github-watch', everyS: 30, tick });
    const per = (id: string) => ticks.filter(each => each.id === id).map(each => each.tick);
    // A first tick catches up once (the gate backfill; the watch reconciling every task it has not seen yet), so it is
    // reported apart and never counted as the steady cost a 30 s or 60 s cadence repeats.
    const catchUp = new Set(['board-gates', 'board-github-watch', 'board-sweep']);
    const lines = [...new Set(ticks.map(each => each.id))].flatMap(id =>
      catchUp.has(id) && per(id).length > 1
        ? [tickLine(`${id} (first tick)`, per(id).slice(0, 1)), tickLine(`${id} (steady ticks)`, per(id).slice(1))]
        : [tickLine(id, per(id))],
    );
    const steady = (id: string, everyS: number) => {
      const runs = per(id).slice(1);
      const main = runs.length === 0 ? 0 : runs.reduce((sum, tick) => sum + (tick.mainMs ?? 0), 0) / runs.length;
      return main / (everyS * 1000);
    };
    const idlePct = (steady('board-sweep', 60) + steady('board-github-watch', 30)) * 100;
    rows.push({
      scenario: 'timer ticks: every job once, the sweep twice, the GitHub watch three times (waits shortened)',
      measured,
      note: [
        ...lines,
        `spawns: gh ${String(w.spawns.gh - sweepSpawns.gh)}, git ${String(w.spawns.git - sweepSpawns.git)} over ${String(w.watchTicks.length)} watch tick(s) (the other jobs: gh ${String(sweepSpawns.gh - spawnsBefore.gh)}, git ${String(sweepSpawns.git - spawnsBefore.git)})`,
        `IDLE main-thread share at the real cadence (60 s sweep + gate sweep, 30 s watch; C): ${idlePct.toFixed(1)} %`,
      ].join('; '),
    });
    idleShare = idlePct;
    // A steady share needs a steady tick to judge: a watch that never ticked past its first would pass the gate empty.
    expect(per('board-github-watch').length).toBeGreaterThanOrEqual(2);
    expectGates({ idle: measured });
  }, 1_800_000);
});

/** Judges the measured windows against the gates that are on. */
function expectGates(measured: { readonly idle?: Measured; readonly get?: Measured }): void {
  if (GATES.idleMainBusyPctMax !== undefined && idleShare !== undefined)
    expect(idleShare).toBeLessThanOrEqual(GATES.idleMainBusyPctMax);
  if (GATES.idleStallBudgetMs !== undefined && measured.idle !== undefined)
    expect(holdProblems(measured.idle.stall.samples, GATES.idleStallBudgetMs)).toEqual([]);
  const get = measured.get?.latency['GET /v1/board/tasks/:taskId'];
  if (GATES.getBudgetMs !== undefined && get !== undefined && MANUAL)
    expect(callProblems(get.samples, GATES.getBudgetMs)).toEqual([]);
  if (GATES.getFsReadsPerOpMax !== undefined && measured.get !== undefined && get !== undefined && get.count > 0)
    expect(sumOf(measured.get.fsCalls, false) / get.count).toBeLessThanOrEqual(GATES.getFsReadsPerOpMax);
  if (GATES.rssMbMax !== undefined && measured.idle !== undefined)
    expect(measured.idle.rssMb.peak).toBeLessThanOrEqual(GATES.rssMbMax);
}
