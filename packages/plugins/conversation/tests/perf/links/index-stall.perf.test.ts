import { afterAll, describe, expect, test } from 'bun:test';
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { statfsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import {
  type FerretId,
  type FerretReading,
  type FerretSummary,
  type HarnessHistoryFiles,
  type HarnessHistorySource,
  type HarnessTranscriptBytes,
  historyFilesOver,
} from '@ferretry/core-ferrets/contract';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import mailboxDaemon from '@ferretry/core-mailbox/daemon';
import { type DrivenClock, diskRoot, owner, type TestHost, testHost } from '@ferretry/kernel/testing';
import { instantFromEpochMs } from '@ferretry/std';
import { callProblems, holdProblems } from '@ferretry/std/testing/gaps';
import conversationDaemon from '../../../daemon/index.ts';
import {
  appendClaude,
  BIG_LARGE_BYTES,
  BIG_SMALL_BYTES,
  claudeExchange,
  idOf,
  type SyntheticStore,
  writeBigTranscript,
  writeStore,
} from '../../support/synthetic-history.ts';
import { wardenStandIn } from '../../support/warden-plugin.ts';
import { CallCounter, hold, type Measured, measure, type Probe } from '../support/loop-measure.ts';

/**
 * THE INDEX STALL BENCH (card B214, PR 0): what the conversation index costs the daemon's MAIN thread on a store the size of the owner's
 * (66,000 transcripts), with the title sweep and a listing exactly as the daemon runs them. It changes no product code and gates nothing
 * yet: it MEASURES, so each fix after it (the title sweep, the incremental listing, the parse worker) shows its own before and after.
 *
 * The store is SYNTHETIC and lives under `mkdtemp(os.tmpdir())` only (removed in `afterAll`); no real transcript, `~/.claude`, `~/.codex` or
 * `~/.ferretry*` is read. Its sources are `historyFilesOver` the kernel's own fenced root (`diskRoot`: the real `rootsPortFor`, so the per-entry
 * lstat and the folder checks are in the number). The daemon halves are the REAL Mailbox and Conversation on the test host, over a fake Ferrets that holds the running ferrets and hands over the trees, driven in
 * process (no port, no daemon, no network) on a REAL clock, so the 5 s title sweep and the 5 s listing freshness run as they do in production.
 *
 *   FY_BENCH_FILES    transcripts in the store (default 6,600, the CI size; the owner's size is 66,000)
 *   FY_BENCH_SECONDS  length of the two timed windows (default 60 when FY_BENCH_FILES is given, else 20)
 *   FY_BENCH_HEAVY    transcripts in the parse-cost subset, each ~512 KiB (default 2,000 when FY_BENCH_FILES is given, else 200)
 *   FY_BENCH_RESULTS  a file to write the results table to (markdown)
 *
 *   FY_BENCH_FILES=66000 nice -n 10 bun test --config=bunfig.perf.toml --timeout 3600000 packages/plugins/conversation/tests/perf/links/index-stall.perf.test.ts
 */

const MANUAL = process.env.FY_BENCH_FILES !== undefined;
const FILES = Number(process.env.FY_BENCH_FILES ?? 6_600);
const SECONDS = Number(process.env.FY_BENCH_SECONDS ?? (MANUAL ? 60 : 20));
const HEAVY_FILES = Number(process.env.FY_BENCH_HEAVY ?? (MANUAL ? 2_000 : 200));
const HEAVY_BYTES = 512 * 1024;
const RESULTS = process.env.FY_BENCH_RESULTS;
/** The 66,000 the owner's store holds, which the parse cost of the subset is scaled to. */
const OWNER_FILES = 66_000;
/** Disk that must stay free for the 1 GiB case and the parse subset to run; below it they are skipped and say so. */
const FREE_BYTES_MIN = 20 * 1024 ** 3;
const RUNNING_FERRETS = 5;
const LISTING_EVERY_MS = 5_000;
/** The period of the `/v1/ferrets` probe: what the web app's polling asks. */
const FERRETS_PROBE_MS = 100;
/** The route probed every 100 ms while a window is open: every route is served by the same main-thread loop, so its latency is the queueing a request sees. */
const BYSTANDER = 'GET /v1/ferrets/:id/queue';
const HOT_APPENDS = 100;
/** The numbers the appended exchanges carry: the hot ones `HOT_FIRST…`, the old file's `OLD_APPEND`, the big file's `BIG_APPEND`. */
const HOT_FIRST = 5_000_000;
const OLD_APPEND = 5_900_000;
const BIG_APPEND = 5_999_999;

/**
 * THE GATES the fixes switch on, as numbers (`undefined` is off). Each is judged on the numbers measured below, so a fix turns a
 * gate on by naming its budget here and nowhere else. The targets come from the plan (§6): idle main-thread busy ≤ 1 %, listing stall p99 ≤ 50 ms,
 * `/v1/ferrets` p99 ≤ 50 ms during the cold build.
 *
 * W1-1 (title sweep) turned on `idleFolderListingsMax` = 0 (an idle tick lists no folder: deterministic) and `idleMainBusyPctMax` = 3: the
 * sweep went from 12.3 % to ~2 % at 66k (M, INDEX-STALL-RESULTS.md), and what is left is NOT the sweep: it is the question watch's transcript
 * tail poll of the five working ferrets (`reader/index.ts` `tail`), another unit's. The plan's 1 % target stays the target; 3 only keeps
 * the sweep from coming back.
 */
const GATES: {
  readonly idleFolderListingsMax: number | undefined;
  readonly idleMainBusyPctMax: number | undefined;
  readonly listingStallBudgetMs: number | undefined;
  readonly coldFerretsBudgetMs: number | undefined;
} = {
  idleFolderListingsMax: 0,
  idleMainBusyPctMax: 3,
  // W1-4 (rebuild/w1-4): 5.8 ms measured after, 6.6 ms before, at 66,000 files.
  listingStallBudgetMs: 50,
  coldFerretsBudgetMs: undefined,
};

/** A clock on real time, so a timer waits as long as it says. Its timers are held until `arm`, so a boot does not start the 2 s warm-up early. */
class RealClock implements DrivenClock {
  #armed = false;
  readonly #held: (() => void)[] = [];
  readonly #cancels = new Set<() => void>();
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
  sleep = async (delay: number, signal?: AbortSignal): Promise<void> =>
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, Number(delay));
      signal?.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(signal.reason);
      });
    });
  advance = async (): Promise<void> => undefined;
  pending = (): number => this.#cancels.size;
  /** Starts the timers the boot asked for. */
  arm(): void {
    this.#armed = true;
    for (const start of this.#held.splice(0)) start();
  }
  stop(): void {
    for (const cancel of [...this.#cancels]) cancel();
    this.#cancels.clear();
  }
}

/**
 * A Ferrets that holds the running ferrets of the bench and hands the index the synthetic history trees, as the real one does with
 * what its harnesses offer. A title the index offers is kept on the ferret as an `auto` one, as the real one keeps it.
 */
class BenchFerrets extends FakeFerrets {
  constructor(
    readonly groups: readonly { readonly harness: string; readonly sources: readonly HarnessHistorySource[] }[],
  ) {
    super();
  }
  async historySources() {
    return this.groups;
  }
  readonly #own = new Map<string, { readonly files: HarnessHistoryFiles; readonly path: string }>();
  /** A running ferret's own transcript, as the proved byte handle its harness hands over (what the title sweep follows). */
  serve(ferret: FerretId, files: HarnessHistoryFiles, path: string): void {
    this.#own.set(ferret, { files, path });
  }
  /** The door the title sweep reads through (Conversation reads a transcript through `reading`, never `harness`). */
  override async reading(ferret: FerretId): Promise<FerretReading | undefined> {
    const own = this.#own.get(ferret);
    if (own === undefined) return undefined;
    const transcriptBytes = async (): Promise<HarnessTranscriptBytes | undefined> => {
      const stat = await own.files.stat(own.path);
      if (stat === undefined) return undefined;
      return {
        format: 'claude',
        file: own.path,
        size: stat.size,
        mtimeMs: stat.modifiedMs,
        read: async (offset, length) => (await own.files.read(own.path, offset, length)) ?? new Uint8Array(),
        stat: async () => {
          const now = await own.files.stat(own.path);
          return now === undefined ? undefined : { size: now.size, mtimeMs: now.modifiedMs };
        },
        close: async () => undefined,
      };
    };
    return { transcriptBytes } as unknown as FerretReading;
  }
  async rosterComplete(): Promise<boolean> {
    return true;
  }
  async adoptTitle(ferret: FerretId, title: string): Promise<'adopted' | 'kept'> {
    const held = await this.get(ferret);
    if (held === undefined || held.titleSource === 'owner') return 'kept';
    this.add({ ...held, title, titleSource: 'auto' } as Partial<FerretSummary> & { readonly id: FerretId });
    return 'adopted';
  }
}

interface ListedRow {
  readonly id: string;
  readonly latest?: string;
  readonly preview?: string;
}
interface Listing {
  readonly conversations: readonly ListedRow[];
  readonly matched: number;
  readonly indexing?: true;
}

interface World {
  readonly parent: string;
  readonly host: TestHost;
  readonly clock: RealClock;
  readonly store: SyntheticStore;
  readonly adapterCalls: CallCounter;
  readonly kernelCalls: CallCounter;
  readonly ferretsProbe: Probe;
  readonly list: (limit?: number) => Promise<Listing>;
  readonly ferretIds: readonly string[];
  /** The ferrets the title sweep adopts titles on: a sweep that read nothing leaves them untitled. */
  readonly ferrets: FakeFerrets;
  readonly bigPaths: readonly string[];
  readonly writeBytes: number;
  readonly diskKiB: number;
}

const diskKiB = (folder: string): number => {
  const du = Bun.spawnSync(['du', '-sk', folder]);
  return Number(new TextDecoder().decode(du.stdout).split('\t')[0]);
};

interface BootOptions {
  readonly files: number;
  readonly bytesEach?: number;
  readonly big: readonly number[];
  readonly ferrets: number;
}

/** A synthetic store and a booted daemon half set over it; a boot that fails removes its own folder. */
async function boot(options: BootOptions): Promise<World> {
  const parent = await mkdtemp(join(tmpdir(), 'fy-index-stall-'));
  try {
    return await bootIn(parent, options);
  } catch (error) {
    await rm(parent, { recursive: true, force: true });
    throw error;
  }
}

async function bootIn(parent: string, options: BootOptions): Promise<World> {
  const kernelCalls = new CallCounter();
  const adapterCalls = new CallCounter();
  const { root, folder } = await diskRoot(parent, disk => kernelCalls.wrap(disk, 'fs.'));
  const nowMs = Date.now();
  const store = await writeStore(
    folder,
    options.files,
    nowMs,
    options.bytesEach === undefined ? {} : { bytesEach: options.bytesEach },
  );
  const bigPaths: string[] = [];
  let writeBytes = store.bytesWritten;
  for (const [index, bytes] of options.big.entries()) {
    const big = await writeBigTranscript(store.claudeHome, 9_000_000 + index, bytes, {
      sparse: bytes > BIG_SMALL_BYTES,
      nowMs,
    });
    bigPaths.push(big.relative);
    writeBytes += big.bytesWritten;
  }
  const claude = historyFilesOver(root, 'claude');
  const codex = historyFilesOver(root, 'codex');
  // Running ferrets whose own transcripts sit in the owner's history, still untitled: what the title sweep waits on.
  const countedClaude = adapterCalls.wrap(claude, 'claude.');
  const ferrets = new BenchFerrets([
    {
      harness: 'claude-code',
      sources: [{ kind: 'computer', label: 'owner', files: countedClaude }],
    },
    { harness: 'codex', sources: [{ kind: 'computer', label: 'owner', files: adapterCalls.wrap(codex, 'codex.') }] },
  ]);
  const ferretIds: FerretId[] = [];
  await mkdir(join(store.claudeHome, 'projects/-work-a'), { recursive: true });
  for (let i = 0; i < options.ferrets; i += 1) {
    const id = `m${String(1_000_000 + i)}-0123abcd` as FerretId;
    const conversation = idOf(8_000_000 + i);
    ferrets.add({ id, state: 'working', harness: 'claude-code', harnessConversation: conversation });
    ferretIds.push(id);
    ferrets.serve(id, countedClaude, `projects/-work-a/${conversation}.jsonl`);
    await writeFile(
      join(store.claudeHome, `projects/-work-a/${conversation}.jsonl`),
      claudeExchange(8_000_000 + i, '/work/a', nowMs),
    );
  }
  const clock = new RealClock();
  const host = await testHost({
    plugins: [mailboxDaemon, conversationDaemon, wardenStandIn],
    fakes: { ferrets, asks: new StubAsksV2() },
    clock,
  });
  return {
    parent,
    host,
    clock,
    store,
    adapterCalls,
    kernelCalls,
    ferretIds,
    ferrets,
    bigPaths,
    writeBytes,
    diskKiB: diskKiB(parent),
    ferretsProbe: {
      name: BYSTANDER,
      everyMs: FERRETS_PROBE_MS,
      run: async () => await host.request('GET', `/v1/ferrets/${ferretIds[0] as string}/queue`, { as: owner() }),
    },
    list: async (limit = 50) => {
      const answer = await host.request('GET', '/v1/links/conversations', { query: { limit: String(limit) } });
      expect(answer.status, JSON.stringify(answer.json())).toBe(200);
      return answer.json<Listing>();
    },
  };
}

async function discard(world: World | undefined): Promise<void> {
  if (world === undefined) return;
  world.clock.stop();
  await rm(world.parent, { recursive: true, force: true });
}

const freeBytes = (): number => {
  const stat = statfsSync(tmpdir());
  return stat.bavail * stat.bsize;
};

interface Row {
  readonly scenario: string;
  /** How many refreshes (title ticks or listings) the window held, to divide the file calls by. */
  readonly refreshes: number;
  readonly measured: Measured;
  readonly note?: string;
}
const rows: Row[] = [];
const notes: string[] = [];
let world: World | undefined;
let heavy: World | undefined;
const diskUse = { peakKiB: 0 };

afterAll(async () => {
  await discard(world);
  await discard(heavy);
  report();
});

const record = (scenario: string, refreshes: number, measured: Measured, note?: string): void => {
  rows.push({ scenario, refreshes, measured, ...(note === undefined ? {} : { note }) });
};

const ms = (value: number): string => (value >= 100 ? value.toFixed(0) : value.toFixed(1));
const calls = (counts: Readonly<Record<string, number>>, prefix: string): number =>
  Object.entries(counts)
    .filter(([name]) => name.startsWith(prefix))
    .reduce((sum, [, count]) => sum + count, 0);

function report(): void {
  const header = [
    '| # | Scenario | secs | main busy % | stall p50 / p99 / max ms | bystander route p50 / p99 ms (n) | `GET /v1/links/conversations` p50 / p99 ms (n) | process CPU % | RSS start / peak / end MB | file calls: kernel fs / history (per refresh, C) |',
    '|---|---|---|---|---|---|---|---|---|---|',
  ];
  const lines = rows.map((row, index) => {
    const m = row.measured;
    const ferrets = m.latency[BYSTANDER];
    const links = m.latency['GET /v1/links/conversations'];
    const kernel = calls(m.fsCalls, 'fs.');
    const history = calls(m.fsCalls, 'claude.') + calls(m.fsCalls, 'codex.');
    const per = (n: number) => (row.refreshes > 0 ? ` (${Math.round(n / row.refreshes).toLocaleString('en-US')})` : '');
    return `| ${String(index + 1)} | ${row.scenario} | ${String(m.seconds)} | ${m.mainBusyPct === undefined ? 'not measured' : String(m.mainBusyPct)} | ${ms(m.stall.p50)} / ${ms(m.stall.p99)} / ${ms(m.stall.max)} | ${ferrets === undefined ? '-' : `${ms(ferrets.p50)} / ${ms(ferrets.p99)} (${String(ferrets.count)})`} | ${links === undefined || links.count === 0 ? '-' : `${ms(links.p50)} / ${ms(links.p99)} (${String(links.count)})`} | ${String(m.processCpuPct)} | ${String(m.rssMb.start)} / ${String(m.rssMb.peak)} / ${String(m.rssMb.end)} | ${kernel.toLocaleString('en-US')}${per(kernel)} / ${history.toLocaleString('en-US')}${per(history)} |`;
  });
  const text = [
    `Files: ${String(FILES)} (synthetic). Windows: ${String(SECONDS)} s. Peak disk used by a store: ${(diskUse.peakKiB / 1024).toFixed(0)} MiB.`,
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

const mainCpuMs = (m: Measured): number | undefined =>
  m.mainBusyPct === undefined ? undefined : Math.round((m.mainBusyPct / 100) * m.seconds * 1000);

describe(`the conversation index on a ${String(FILES)}-file synthetic store`, () => {
  const big = freeBytes() >= FREE_BYTES_MIN ? [BIG_SMALL_BYTES, BIG_LARGE_BYTES] : [BIG_SMALL_BYTES];

  test('1. cold build: the first listing starts the build and the daemon keeps answering while it runs', async () => {
    world = await boot({ files: FILES, big, ferrets: RUNNING_FERRETS });
    diskUse.peakKiB = Math.max(diskUse.peakKiB, world.diskKiB);
    notes.push(
      `Store: ${String(world.store.files)} transcripts + ${String(big.length)} big (${big.map(bytes => `${String(Math.round(bytes / 1024 / 1024))} MiB`).join(', ')}${big.length < 2 ? '; the 1 GiB case was SKIPPED: under 20 GB free' : '; the 1 GiB one is sparse (head, hole, tail)'}) + ${String(RUNNING_FERRETS)} running ferrets' own transcripts; disk used ${(world.diskKiB / 1024).toFixed(0)} MiB for ${(world.writeBytes / 1024 / 1024).toFixed(0)} MiB of written content.`,
    );
    const expected = world.store.files + big.length + RUNNING_FERRETS;
    let last: Listing = { conversations: [], matched: 0, indexing: true };
    const links: Probe = {
      name: 'GET /v1/links/conversations',
      everyMs: 1_000,
      run: async () => {
        last = await (world as World).list();
      },
    };
    world.clock.arm();
    const { measured } = await measure(
      async () => {
        const deadline = Date.now() + 30 * 60_000;
        while ((last.indexing === true || last.matched < expected) && Date.now() < deadline) await hold(200);
      },
      { probes: [world.ferretsProbe, links], counters: [world.kernelCalls, world.adapterCalls] },
    );
    record(
      `cold build (${String(FILES)} tiny files: walk + per-file overhead)`,
      1,
      measured,
      `${String(last.matched)} of ${String(expected)} rows indexed`,
    );
    expect(last.matched).toBeGreaterThanOrEqual(Math.floor(expected * 0.99));
    expectGates({ cold: measured });
  });

  test('2. idle: five untitled running ferrets, and only the 5 s title sweep', async () => {
    const w = world as World;
    // Claude Code writes its own `ai-title` into each running ferret's transcript BEFORE the window: only the title sweep, reading
    // through the `reading` door, can carry it to the ferret. A sweep that reads nothing leaves all five on their first title.
    const swept = (i: number): string => `swept title ${String(i)}`;
    for (let i = 0; i < w.ferretIds.length; i += 1)
      await appendFile(
        join(w.store.claudeHome, `projects/-work-a/${idOf(8_000_000 + i)}.jsonl`),
        `${JSON.stringify({ type: 'ai-title', aiTitle: swept(i), sessionId: idOf(8_000_000 + i) })}\n`,
      );
    const { measured } = await measure(async () => await hold(SECONDS * 1000), {
      probes: [w.ferretsProbe],
      counters: [w.kernelCalls, w.adapterCalls],
    });
    record(
      `idle ${String(SECONDS)} s, ${String(RUNNING_FERRETS)} untitled running ferrets (title sweep)`,
      Math.floor(SECONDS / 5),
      measured,
    );
    expectGates({ idle: measured });
    // the sweep must have READ: exactly the title written above stands on all five, so an idle sweep can never be green
    const shown = await Promise.all(
      w.ferretIds.map(async id => {
        const held = await w.ferrets.get(id as FerretId);
        return { title: held?.title, titleSource: held?.titleSource };
      }),
    );
    expect(shown).toEqual(w.ferretIds.map((_, i) => ({ title: swept(i), titleSource: 'auto' })));
  });

  test('3. a listing every 5 s', async () => {
    const w = world as World;
    const links: Probe = {
      name: 'GET /v1/links/conversations',
      everyMs: LISTING_EVERY_MS,
      run: async () => {
        await w.list();
      },
    };
    const { measured } = await measure(async () => await hold(SECONDS * 1000), {
      probes: [w.ferretsProbe, links],
      counters: [w.kernelCalls, w.adapterCalls],
    });
    record(
      `a listing every 5 s for ${String(SECONDS)} s (title sweep still running)`,
      Math.floor(SECONDS / 5),
      measured,
    );
    expectGates({ listing: measured });
  });

  test('4. appends: 100 to hot files and 1 to an old file, then listings', async () => {
    const w = world as World;
    const hot = w.store.claudePaths.slice(0, HOT_APPENDS);
    const old = w.store.claudePaths.at(-1) as string;
    const nowMs = Date.now();
    await Promise.all(
      hot.map(async (path, index) => await appendClaude(w.store.claudeHome, path, HOT_FIRST + index, nowMs)),
    );
    await appendClaude(w.store.claudeHome, old, OLD_APPEND, nowMs);
    /** The appended exchanges name their own number (`module 5000007`), so which appends a listing shows is read off its rows. */
    const seen = (listing: Listing): { hot: number; old: boolean } => {
      const numbers = listing.conversations.map(row => Number(/module (\d+)/u.exec(row.latest ?? '')?.[1]));
      return {
        hot: numbers.filter(n => n >= HOT_FIRST && n < HOT_FIRST + HOT_APPENDS).length,
        old: numbers.includes(OLD_APPEND),
      };
    };
    const afterEach: string[] = [];
    const links: Probe = {
      name: 'GET /v1/links/conversations',
      everyMs: 5_500,
      run: async () => {
        const found = seen(await w.list(HOT_APPENDS + 20));
        afterEach.push(`${String(found.hot)}/${String(HOT_APPENDS)} hot, old ${found.old ? 'seen' : 'not seen'}`);
      },
    };
    const { measured } = await measure(async () => await hold(4 * 5_500 - 1_000), {
      probes: [w.ferretsProbe, links],
      counters: [w.kernelCalls, w.adapterCalls],
    });
    record(
      `${String(HOT_APPENDS)} hot appends + 1 old append, then listings every 5.5 s`,
      afterEach.length,
      measured,
      `visible after each listing: ${afterEach.join('; ')}`,
    );
  });

  test('5. one append to the largest transcript, then a listing', async () => {
    const w = world as World;
    const target = w.bigPaths.at(-1) as string;
    await appendClaude(w.store.claudeHome, target, BIG_APPEND, Date.now());
    const links: Probe = {
      name: 'GET /v1/links/conversations',
      everyMs: 5_500,
      run: async () => {
        await w.list();
      },
    };
    const { measured } = await measure(async () => await hold(2 * 5_500 - 1_000), {
      probes: [w.ferretsProbe, links],
      counters: [w.kernelCalls, w.adapterCalls],
    });
    const shown = (await w.list()).conversations.some(row => /module 5999999/u.test(row.latest ?? ''));
    record(
      `one append to the ${big.length < 2 ? '100 MiB' : '1 GiB'} transcript, then listings every 5.5 s`,
      2,
      measured,
      `the append is ${shown ? '' : 'NOT '}shown by the last listing`,
    );
    await discard(world);
    world = undefined;
  });

  test('6. parse cost: a subset of ~512 KiB transcripts, cold build, scaled to 66,000 (C)', async () => {
    const fits = freeBytes() >= FREE_BYTES_MIN;
    if (!fits) {
      notes.push('The parse-cost subset was SKIPPED: under 20 GB free.');
      return;
    }
    heavy = await boot({ files: HEAVY_FILES, bytesEach: HEAVY_BYTES, big: [], ferrets: 1 });
    diskUse.peakKiB = Math.max(diskUse.peakKiB, heavy.diskKiB);
    const w = heavy;
    let last: Listing = { conversations: [], matched: 0, indexing: true };
    const links: Probe = {
      name: 'GET /v1/links/conversations',
      everyMs: 1_000,
      run: async () => {
        last = await w.list();
      },
    };
    w.clock.arm();
    const { measured } = await measure(
      async () => {
        const deadline = Date.now() + 30 * 60_000;
        while ((last.indexing === true || last.matched < HEAVY_FILES) && Date.now() < deadline) await hold(200);
      },
      { probes: [w.ferretsProbe, links], counters: [w.kernelCalls, w.adapterCalls] },
    );
    const cpu = mainCpuMs(measured);
    const per = cpu === undefined ? undefined : cpu / HEAVY_FILES;
    record(
      `cold build of ${String(HEAVY_FILES)} files of ${String(HEAVY_BYTES / 1024)} KiB (parse cost)`,
      1,
      measured,
      per === undefined
        ? `${String(last.matched)} rows indexed; per-file main-thread CPU not measured here`
        : `${String(last.matched)} rows indexed; main-thread CPU ${per.toFixed(1)} ms per file (M), so ${String(OWNER_FILES.toLocaleString('en-US'))} files of this size would take ${((per * OWNER_FILES) / 1000).toFixed(0)} s of main-thread CPU (C)`,
    );
    expect(last.matched).toBeGreaterThanOrEqual(Math.floor(HEAVY_FILES * 0.99));
    await discard(heavy);
    heavy = undefined;
  });
});

/** Judges the measured windows against the gates that are on; a gate that is off asserts nothing. */
function expectGates(measured: {
  readonly cold?: Measured;
  readonly idle?: Measured;
  readonly listing?: Measured;
}): void {
  if (GATES.idleFolderListingsMax !== undefined && measured.idle !== undefined) {
    const listings = Object.entries(measured.idle.fsCalls).reduce(
      (sum, [name, count]) => sum + (name.endsWith('.entries') ? count : 0),
      0,
    );
    expect(listings).toBeLessThanOrEqual(GATES.idleFolderListingsMax);
  }
  if (GATES.idleMainBusyPctMax !== undefined && measured.idle?.mainBusyPct !== undefined)
    expect(measured.idle.mainBusyPct).toBeLessThanOrEqual(GATES.idleMainBusyPctMax);
  if (GATES.listingStallBudgetMs !== undefined && measured.listing !== undefined)
    expect(holdProblems(measured.listing.stall.samples, GATES.listingStallBudgetMs)).toEqual([]);
  const cold = measured.cold?.latency[BYSTANDER];
  if (GATES.coldFerretsBudgetMs !== undefined && cold !== undefined)
    expect(callProblems(cold.samples, GATES.coldFerretsBudgetMs)).toEqual([]);
}
