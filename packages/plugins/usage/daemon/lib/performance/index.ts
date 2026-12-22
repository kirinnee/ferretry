import { platform } from 'node:os';
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import { ApiError, type KernelPorts } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import {
  type BudgetVerdict,
  PERFORMANCE_REPORT_VERSION,
  type PerformanceProfileView,
  type PerformanceReport,
  pathShape,
} from '../../../contract/index.ts';
import {
  type ProcessReading,
  readProcess,
  type StackSampler,
  startStackSampler,
} from '../../adapters/performance/process.ts';
import { Gauge, rate, round, Window } from './window.ts';

const GAUGE_INTERVAL_MS = 1_000;
/** How often the stack sampler is emptied: JavaScriptCore keeps every sample until it is handed over. */
const DRAIN_INTERVAL_MS = 1_000;
/** A tick this late or later is a stall the profile names (the report also counts blocks over 250 ms). */
const STALL_RECORDED_MS = 100;
/** How many finished reports are kept for a reader that asks again. */
const KEPT_REPORTS = 3;
const MEGABYTE = 1_048_576;
/** How many polled directories a report names before it only counts the rest. */
const POLLED_NAMED = 5;
/** JavaScriptCore's default sampling interval (about one sample per millisecond of JavaScript, measured). */
const SAMPLE_INTERVAL_MS = 1;

/**
 * WHAT AN IDLE DAEMON MAY COST: the owner's fleet with nobody touching it. Everything it spends then is overhead, and on a Mac
 * whose endpoint security inspects every process start and file open, overhead is what made it lag. A budget this report cannot
 * see is left out of the verdict, never passed.
 */
const IDLE_BUDGETS: readonly {
  name: string;
  unit: string;
  limit: number;
  measure: (report: PerformanceReport) => number | undefined;
}[] = [
  { name: 'daemon CPU', unit: '% of one core', limit: 5, measure: r => r.resources.cpu.percentOfCore },
  { name: 'child processes', unit: 'per minute', limit: 30, measure: r => r.childProcesses.perMinute },
  { name: 'longest event-loop block', unit: 'ms', limit: 100, measure: r => r.eventLoop.lag.maxMs },
  {
    name: 'file operations through the daemon’s ports',
    unit: 'per second',
    limit: 100,
    measure: r => r.fileOperations.perSecond,
  },
  { name: 'read/write system calls', unit: 'per second', limit: 1_000, measure: r => r.resources.syscalls?.perSecond },
];

const judge = (report: PerformanceReport): BudgetVerdict[] =>
  IDLE_BUDGETS.flatMap(({ measure, ...budget }) => {
    const actual = measure(report);
    return actual === undefined ? [] : [{ ...budget, actual, ok: actual <= budget.limit }];
  });

/**
 * The sentence that says how much of the CPU the stacks can explain, or nothing when they explain most of it: a daemon that spends
 * its CPU starting processes and waiting on I/O threads shows a few hundred samples against seconds of CPU.
 */
function sampledShare(samples: number, cpuMs: number): string | undefined {
  if (samples === 0 || cpuMs <= 0) return undefined;
  const share = Math.min(1, (samples * SAMPLE_INTERVAL_MS) / cpuMs);
  if (share >= 0.5) return undefined;
  return `The sampled stacks cover about ${String(Math.round(samples * SAMPLE_INTERVAL_MS))} ms of main-thread JavaScript, ${String(Math.round(share * 100))}% of the daemon’s ${String(Math.round(cpuMs))} ms of CPU; the rest is native work they cannot see — the I/O thread pool, the kernel, garbage collection, starting child processes.`;
}

/** Each polled directory is written as its SHAPE, so the line is as shareable as the rest; the hub's free-text detail may quote a path. */
function polledLimitation(kernel: Pick<KernelPorts, 'fileEvents' | 'paths'>): string[] {
  const polled = kernel.fileEvents.polled();
  if (polled.length === 0) return [];
  const roots = { home: kernel.paths.home() };
  const named = polled.slice(0, POLLED_NAMED).map(entry => `${pathShape(entry.directory, roots)} (${entry.reason})`);
  const more = polled.length > POLLED_NAMED ? `, and ${String(polled.length - POLLED_NAMED)} more` : '';
  const every = Math.round((polled[0]?.everyMs ?? 0) / 1_000);
  return [
    `The file-event hub could not watch ${String(polled.length)} director${polled.length === 1 ? 'y' : 'ies'} and polls ${polled.length === 1 ? 'it' : 'them'} every ${String(every)} s instead: ${named.join(', ')}${more}.`,
  ];
}

/**
 * A window onto the daemon's own counters, for a number of seconds, turned into a report. The instruments (the kernel's loop tick,
 * its routes, programs and file calls, the runtime's stack sampler) are wired for as long as the daemon runs but record only into
 * an open window, so a profile is a window onto work that was always counted, not a different daemon.
 *
 * ONE PROFILE RUNS AT A TIME and asking for another joins it: two overlapping windows would each see the other's reads as load.
 * `start` answers at once and the report is read by id, so a dropped relay connection costs a retry of the read, not the window.
 * The report names no path content and no secret.
 */
export function buildPerformance(deps: {
  readonly kernel: Pick<KernelPorts, 'clock' | 'loop' | 'lifecycle' | 'ids' | 'selfCounters' | 'fileEvents' | 'paths'>;
  readonly ferrets: Pick<FerretsApi, 'list'>;
  readonly version: string;
  /** The runtime's stack sampler; a test stands in. */
  readonly startSampler?: typeof startStackSampler;
}) {
  const { kernel } = deps;
  const open = new Set<Window>();
  let unhearWork: (() => void) | undefined;
  let running: { id: string; startedAtMs: number; endsAtMs: number } | undefined;
  const finished = new Map<string, PerformanceReport>();
  let sampler: StackSampler | undefined;
  let samplingStarted = false;

  const each = (record: (window: Window) => void): void => {
    for (const window of open) record(window);
  };
  // The kernel's own tick, heard for as long as the daemon runs: with no window open the observer returns at once.
  kernel.lifecycle.onStop(
    kernel.loop.observe((lagMs, atMs, during) => {
      if (open.size === 0) return;
      each(window => window.loopTick(lagMs));
      if (lagMs >= STALL_RECORDED_MS) {
        const labels = during();
        each(window => window.stall({ atMs: atMs - lagMs, durationMs: lagMs, during: labels }));
      }
    }),
  );
  // The kernel is subscribed to for its work only while a window is open, so with no profile it measures nothing.
  kernel.lifecycle.onStop(() => unhearWork?.());
  const hearWork = (): void => {
    unhearWork = kernel.loop.observeWork({
      route: (route, wallMs, status, bytes) => each(window => window.route(route, wallMs, status, bytes)),
      childStarted: program => each(window => window.childStarted(program)),
      childExited: (program, wallMs) => each(window => window.childExited(program, wallMs)),
      file: (operation, wallMs) => each(window => window.fileOperation(operation, wallMs)),
    });
  };
  const close = (window: Window): void => {
    open.delete(window);
    if (open.size === 0) {
      unhearWork?.();
      unhearWork = undefined;
    }
  };

  /** Samples go to the open windows, else are dropped unread; started by the first profile, a daemon nobody profiles never starts it. */
  async function ensureSampling(): Promise<void> {
    if (samplingStarted) return;
    samplingStarted = true;
    sampler = await (deps.startSampler ?? startStackSampler)();
    if (sampler === undefined) return;
    kernel.clock.every(milliseconds(DRAIN_INTERVAL_MS), () => {
      try {
        if (open.size === 0) sampler?.discard();
        else {
          const samples = sampler?.drain() ?? [];
          each(window => window.samples(samples));
        }
      } catch {
        // A sampler that failed once is a window with fewer samples, never a daemon that stops answering.
      }
    });
  }

  async function report(
    window: Window,
    startedAtMs: number,
    first: ProcessReading,
    last: ProcessReading,
    memory: Record<'rss' | 'heap' | 'external', Gauge>,
  ): Promise<PerformanceReport> {
    const endedAtMs = kernel.clock.nowMs();
    const windowMs = Math.max(1, endedAtMs - startedAtMs);
    const tables = window.tables(windowMs);
    const userMs = Math.max(0, last.cpuUserMicros - first.cpuUserMicros) / 1_000;
    const systemMs = Math.max(0, last.cpuSystemMicros - first.cpuSystemMicros) / 1_000;
    const fleet = await deps.ferrets.list().then(
      all => ({ sessions: all.length, running: all.filter(ferret => ferret.state !== 'stopped').length }),
      () => undefined,
    );
    const syscalls =
      first.syscalls === undefined || last.syscalls === undefined
        ? undefined
        : {
            reads: Math.max(0, last.syscalls.reads - first.syscalls.reads),
            writes: Math.max(0, last.syscalls.writes - first.syscalls.writes),
          };
    const childrenMs =
      first.childrenCpuMs === undefined || last.childrenCpuMs === undefined
        ? undefined
        : Math.max(0, last.childrenCpuMs - first.childrenCpuMs);
    const linux = platform() === 'linux';
    const built: Omit<PerformanceReport, 'budgets' | 'limitations'> = {
      version: PERFORMANCE_REPORT_VERSION,
      startedAt: new Date(startedAtMs).toISOString(),
      endedAt: new Date(endedAtMs).toISOString(),
      windowMs,
      daemon: {
        version: deps.version,
        platform: platform(),
        arch: process.arch,
        runtime: 'bun',
        uptimeSeconds: Math.round(process.uptime()),
      },
      ...(fleet === undefined ? {} : { fleet }),
      resources: {
        cpu: {
          userMs: round(userMs),
          systemMs: round(systemMs),
          percentOfCore: round(((userMs + systemMs) / windowMs) * 100),
          ...(childrenMs === undefined ? {} : { childrenMs: round(childrenMs) }),
        },
        memory: { rssMb: memory.rss.stats(), heapUsedMb: memory.heap.stats(), externalMb: memory.external.stats() },
        ...(syscalls === undefined
          ? {}
          : { syscalls: { ...syscalls, perSecond: rate(syscalls.reads + syscalls.writes, windowMs, 1_000) } }),
        contextSwitches: {
          voluntary: Math.max(0, last.voluntaryContextSwitches - first.voluntaryContextSwitches),
          involuntary: Math.max(0, last.involuntaryContextSwitches - first.involuntaryContextSwitches),
        },
      },
      ...tables,
      // Nothing labels background work or runs a worker thread, so these two tables exist for the report's shape only.
      activities: [],
      workers: [],
    };
    return {
      ...built,
      budgets: judge({ ...built, budgets: [], limitations: [] }),
      limitations: [
        'File operations are the host filesystem seam’s calls by method, with no path; calls made through a held directory, and the state and config stores (which use their own filesystem adapter), are not counted.',
        ...(linux ? [] : ['System-call counts and children’s CPU are read from /proc and exist on Linux only.']),
        ...(sampler === undefined
          ? ['The runtime has no stack sampler, or it has not started, so the CPU profile is empty.']
          : []),
        ...polledLimitation(kernel),
        ...[sampledShare(tables.cpuProfile.samples, userMs + systemMs)].filter(line => line !== undefined),
      ],
    };
  }

  function begin(seconds: number): void {
    const startedAtMs = kernel.clock.nowMs();
    const window = new Window(startedAtMs);
    open.add(window);
    if (open.size === 1) hearWork();
    const memory = { rss: new Gauge(), heap: new Gauge(), external: new Gauge() };
    const sample = (reading: ProcessReading): void => {
      memory.rss.add(reading.rssBytes / MEGABYTE);
      memory.heap.add(reading.heapUsedBytes / MEGABYTE);
      memory.external.add(reading.externalBytes / MEGABYTE);
    };
    const id = kernel.ids.mint('profile');
    running = { id, startedAtMs, endsAtMs: startedAtMs + seconds * 1_000 };
    void (async () => {
      const first = await readProcess(kernel.selfCounters);
      sample(first);
      const stopGauges = kernel.clock.every(milliseconds(GAUGE_INTERVAL_MS), () => {
        void readProcess(kernel.selfCounters).then(sample, () => undefined);
      });
      await new Promise<void>(resolve => kernel.clock.after(milliseconds(seconds * 1_000), resolve));
      stopGauges();
      const last = await readProcess(kernel.selfCounters);
      sample(last);
      close(window);
      return await report(window, startedAtMs, first, last, memory);
    })().then(
      done => {
        running = undefined;
        finished.set(id, done);
        while (finished.size > KEPT_REPORTS) finished.delete(finished.keys().next().value as string);
      },
      () => {
        close(window);
        running = undefined;
      },
    );
  }

  const runningView = (): PerformanceProfileView => {
    const now = running as NonNullable<typeof running>;
    return {
      state: 'running',
      id: now.id,
      startedAt: new Date(now.startedAtMs).toISOString(),
      endsAt: new Date(now.endsAtMs).toISOString(),
    };
  };
  const start = (seconds: number): PerformanceProfileView => {
    void ensureSampling();
    if (running === undefined) begin(seconds);
    return runningView();
  };
  const view = (id: string): PerformanceProfileView | undefined => {
    if (running?.id === id) return runningView();
    const done = finished.get(id);
    return done === undefined ? undefined : { state: 'finished', id, report: done };
  };

  return {
    start,
    view,
    routes: {
      start: async ({ body }: { body: { seconds: number } }) => start(body.seconds),
      read: async ({ params }: { params: { id: string } }) => {
        const found = view(params.id);
        if (found === undefined) throw new ApiError(404, 'no such profile on this daemon', 'profile_not_found');
        return found;
      },
    },
  };
}
