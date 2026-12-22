/** THE DAEMON'S PERFORMANCE REPORT, MADE TO BE SHARED: no session text, command arguments, file contents or raw paths (a path is a PATTERN, a command its program and subcommand). EVERY SECTION IS A WINDOW: `startedAt` to `endedAt`, nothing before. */
import { z } from 'zod';

export const PERFORMANCE_REPORT_VERSION = 1;
export const PERFORMANCE_PROFILE_MIN_SECONDS = 5;
export const PERFORMANCE_PROFILE_MAX_SECONDS = 300;
export const PERFORMANCE_PROFILE_DEFAULT_SECONDS = 30;

const Count = z.number().int().nonnegative();
const Ms = z.number().nonnegative();
const Share = z.number().min(0).max(1);
const Name = z.string().min(1);

/** Milliseconds. */
const DurationStatsSchema = z.object({ totalMs: Ms, p50Ms: Ms, p95Ms: Ms, maxMs: Ms });
export type DurationStats = z.infer<typeof DurationStatsSchema>;

const Occurrences = { count: Count, perMinute: Ms };

const ChildProcessStatsSchema = z.object({
  command: Name,
  ...Occurrences,
  /** Started synchronously, holding the event loop until they exited. */
  synchronous: Count,
  wall: DurationStatsSchema,
  /** The innermost timer or job in flight that started them, busiest first (`(no named work)` counts the rest). */
  by: z.array(z.object({ activity: Name, count: Count })).optional(),
});

const RouteStatsSchema = z.object({
  route: Name,
  ...Occurrences,
  /** Answers with a status of 400 or more. */
  errors: Count,
  wall: DurationStatsSchema,
  /** Response body bytes, summed and at most. */
  bytes: z.object({ total: Count, max: Count }),
});
export type RouteStats = z.infer<typeof RouteStatsSchema>;

const HotSchema = { samples: Count, share: Share };
const GaugeStatsSchema = z.object({ min: z.number(), mean: z.number(), max: z.number() });

/** The work one worker thread did, AS IT REPORTED IT: the daemon's own instruments see nothing a worker does. */
const WorkerWorkSchema = z.object({
  jobs: Count,
  perMinute: Ms,
  wall: DurationStatsSchema,
  childProcesses: z.array(ChildProcessStatsSchema),
  fileReads: Count,
  fetches: Count,
  /** The worker's own heap after each job; RSS cannot be split by thread. */
  heapMb: GaugeStatsSchema,
});

const BudgetVerdictSchema = z.object({ name: Name, unit: Name, limit: Ms, actual: Ms, ok: z.boolean() });
export type BudgetVerdict = z.infer<typeof BudgetVerdictSchema>;

/** The session-worker pool (docs/performance.md › "Session workers"); `max` is `sessionWorkers.max`. */
const SessionWorkerPoolSchema = z.object({
  /** `false` when every session is observed on the main thread. */
  enabled: z.boolean(),
  max: z.number().int().positive(),
  threads: Count,
  /** Sessions each running thread observes, busiest first. */
  sessionsPerThread: z.array(Count),
});

/** Added by `fy daemon profile` (the daemon cannot read its own service definition); `processType` is `null` when launchd declares none. */
const DaemonServiceFactsSchema = z.object({
  manager: z.enum(['systemd', 'launchd', 'direct']),
  processType: z.string().nullable().optional(),
});

/** Added by `fy daemon profile --trace-syscalls`: a process cannot trace its own system calls, and a tracer needs the operator's permission. */
const SyscallTraceSchema = z.object({
  tool: z.enum(['strace', 'fs_usage']),
  seconds: z.number().positive(),
  total: Count,
  perSecond: Ms,
  /** Busiest first, cut to the top ones. */
  top: z.array(z.object({ call: Name, path: Name, count: Count, perSecond: Ms })),
  /** Programs started, as the tracer saw their `execve`. */
  executions: z.array(z.object({ command: Name, count: Count })),
});

export const PerformanceReportSchema = z.object({
  version: z.literal(PERFORMANCE_REPORT_VERSION),
  startedAt: Name,
  endedAt: Name,
  windowMs: z.number().positive(),
  daemon: z.object({
    version: z.string(),
    platform: z.string(),
    arch: z.string(),
    runtime: z.string(),
    uptimeSeconds: Ms,
  }),
  /** Absent where the index could not be read. */
  fleet: z.object({ sessions: Count, running: Count }).optional(),
  resources: z.object({
    cpu: z.object({
      userMs: Ms,
      systemMs: Ms,
      /** User and system time over the window, as a percentage of one core. */
      percentOfCore: Ms,
      /** CPU used by children that exited inside the window (Linux only). */
      childrenMs: Ms.optional(),
    }),
    memory: z.object({ rssMb: GaugeStatsSchema, heapUsedMb: GaugeStatsSchema, externalMb: GaugeStatsSchema }),
    /** Read and write system calls of the daemon itself, sockets included (Linux only). */
    syscalls: z.object({ reads: Count, writes: Count, perSecond: z.number() }).optional(),
    contextSwitches: z.object({ voluntary: Count, involuntary: Count }),
  }),
  eventLoop: z.object({
    ticks: Count,
    lag: z.object({ p50Ms: z.number(), p95Ms: z.number(), maxMs: z.number() }),
    blocksOver100Ms: Count,
    blocksOver250Ms: Count,
    blockedMs: Ms,
    /** Periods nothing could run, longest first, with what ran and where the samples were. */
    stalls: z.array(
      z.object({
        /** Milliseconds after the window started. */
        atOffsetMs: Ms,
        durationMs: Ms,
        during: z.array(z.string()),
        stacks: z.array(z.object({ stack: z.string(), share: Share })),
      }),
    ),
  }),
  /** Where the sampled main-thread stacks spent the window; empty when the sampler is off. */
  cpuProfile: z.object({
    samples: Count,
    self: z.array(z.object({ frame: Name, ...HotSchema })),
    inclusive: z.array(z.object({ frame: Name, ...HotSchema })),
    stacks: z.array(z.object({ stack: Name, ...HotSchema })),
  }),
  /** Labelled background work: a timer's tick, a housekeeping job, a boot step. */
  activities: z.array(z.object({ name: Name, ...Occurrences, wall: DurationStatsSchema })),
  routes: z.array(RouteStatsSchema),
  childProcesses: z.object({ total: Count, perMinute: Ms, commands: z.array(ChildProcessStatsSchema) }),
  fileOperations: z.object({
    total: Count,
    perSecond: Ms,
    top: z.array(z.object({ operation: Name, path: Name, count: Count, perSecond: Ms, wall: DurationStatsSchema })),
  }),
  workers: z.array(
    z.object({
      name: Name,
      /** Requests waiting for or held by the worker. */
      inFlight: GaugeStatsSchema,
      /** Absent for a worker that reports nothing of its own, or did no job in the window. */
      work: WorkerWorkSchema.optional(),
    }),
  ),
  /** Absent from a daemon that predates the pool. */
  sessionWorkers: SessionWorkerPoolSchema.optional(),
  /** The budgets the product holds an idle daemon to. */
  budgets: z.array(BudgetVerdictSchema),
  syscallTrace: SyscallTraceSchema.optional(),
  service: DaemonServiceFactsSchema.optional(),
  /** What this report cannot see, so a reader does not mistake a gap for a zero. */
  limitations: z.array(z.string()),
});
export type PerformanceReport = z.infer<typeof PerformanceReportSchema>;

export const PerformanceProfileRequestSchema = z.object({
  seconds: z.number().int().min(PERFORMANCE_PROFILE_MIN_SECONDS).max(PERFORMANCE_PROFILE_MAX_SECONDS),
});

/** A PROFILE IS STARTED, THEN READ: one long request over a relay is one dropped connection from losing the window, so the start answers at once with an id and the reader asks again. */
export const PerformanceProfileViewSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('running'), id: Name, startedAt: Name, endsAt: Name }),
  z.object({ state: z.literal('finished'), id: Name, report: PerformanceReportSchema }),
]);
export type PerformanceProfileView = z.infer<typeof PerformanceProfileViewSchema>;

// ── What a shareable report may say about a path or a command: only its SHAPE ────────────────────

/** Where the paths a report names are rooted. */
interface PathRoots {
  /** The person's home directory, written `~`. */
  readonly home: string;
  /** The daemon's state home when NOT under `home` (`FY_HOME` elsewhere), written `<fy-home>`. */
  readonly stateHome?: string;
}

/** The OS's and package managers' top-level directories: their layout names a program, not the person. */
const SYSTEM_ROOTS = new Set([
  'proc',
  'sys',
  'dev',
  'etc',
  'usr',
  'nix',
  'lib',
  'lib64',
  'bin',
  'sbin',
  'opt',
  'System',
  'Library',
  'Applications',
]);

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/giu;
const SESSION_ID = /^[a-z0-9]{6,12}-[0-9a-f]{8}$/u;
/** Dates and instants inside a file name: `rollout-2026-10-21T08-12-44-…`. */
const DATE = /\d{4}-\d{2}-\d{2}(?:[T_]\d{2}[-:]\d{2}(?:[-:]\d{2}(?:\.\d+)?)?Z?)?/gu;
const LONG_HEX = /\b[0-9a-f]{12,}\b/giu;
const NUMBER = /\d{2,}/gu;
/** A directory name that is a program's own layout (`sessions`, `projects`), not the person's. */
const STRUCTURAL = /^[a-z][a-z0-9_-]{0,23}$/u;

/** One path segment with every identifier in it replaced by its kind. */
function segmentShape(segment: string): string {
  if (SESSION_ID.test(segment)) return '<session>';
  // A Claude project directory is its working directory with `/` written `-`: the project's name.
  if (segment.startsWith('-') && segment.length > 1) return '<project>';
  if (segment.includes('@')) return '<id>';
  return segment.replace(UUID, '<uuid>').replace(DATE, '<date>').replace(LONG_HEX, '<hex>').replace(NUMBER, '<n>');
}

/** Inside a program's own directory: a structural name stays, anything else is shaped. */
function keepStructural(segment: string): string {
  const shaped = segmentShape(segment);
  return shaped === segment && !STRUCTURAL.test(segment) && !segment.includes('.') ? '<name>' : shaped;
}

/** The last segment only, shaped: a person's directories never reach the report. */
const shapeTail = (segments: readonly string[]): string => segmentShape(segments[segments.length - 1] ?? '');

/** A store path keeps its package name (which program it is) and drops its hash. */
function shapeStore(segments: readonly string[]): string {
  const [entry, ...rest] = segments;
  if (entry === undefined) return '';
  return [entry.replace(/^[0-9a-z]{32}-/u, '<hash>-'), ...rest.map(segmentShape)].join('/');
}

const within = (root: string, candidate: string): boolean =>
  root !== '' && (candidate === root || candidate.startsWith(`${root}/`));

/** The shape of `path`, safe to share: from `~` under home (a dot-directory keeps its layout with identifiers as their kind, anything else only the file's name), a system directory keeps its shaped layout, elsewhere only the first segment and the name; `<fy-home>` for a state home outside home. */
export function pathShape(path: string, roots: PathRoots): string {
  if (path === '') return '<empty>';
  const home = roots.home.replace(/\/+$/u, '');
  const stateHome = roots.stateHome?.replace(/\/+$/u, '') ?? '';
  // A state home under home is already written from `~` with its layout kept.
  if (!within(home, stateHome) && within(stateHome, path)) {
    const inside = path
      .slice(stateHome.length)
      .split('/')
      .filter(segment => segment !== '');
    return ['<fy-home>', ...inside.map(keepStructural)].join('/');
  }
  const underHome = within(home, path);
  const segments = (underHome ? path.slice(home.length) : path).split('/').filter(segment => segment !== '');
  if (!underHome) {
    if (!path.startsWith('/')) return segments.length === 0 ? '<relative>' : `<relative>/${shapeTail(segments)}`;
    if (segments.length === 0) return '/';
    if (segments[0] === 'nix' && segments[1] === 'store') return `/nix/store/${shapeStore(segments.slice(2))}`;
    const [top = ''] = segments;
    if (SYSTEM_ROOTS.has(top)) return `/${segments.map(segmentShape).join('/')}`;
    if (segments.length === 1) return `/${segmentShape(top)}`;
    return segments.length === 2
      ? `/${segmentShape(top)}/${shapeTail(segments)}`
      : `/${segmentShape(top)}/…/${shapeTail(segments)}`;
  }
  if (segments.length === 0) return '~';
  const [first, ...rest] = segments as [string, ...string[]];
  if (!first.startsWith('.')) return segments.length === 1 ? `~/${segmentShape(first)}` : `~/…/${shapeTail(segments)}`;
  return `~/${[first, ...rest.map(keepStructural)].join('/')}`;
}

/** A subcommand is one plain word: `capture-pane`, `status`. */
const SUBCOMMAND = /^[a-z][a-z0-9-]{1,40}$/u;

/** The program and first plain-word subcommand only (`tmux capture-pane`), so no argument that could carry content survives. */
export function commandLabel(argv: readonly string[]): string {
  const program = argv[0] ?? '';
  const name = program.slice(program.lastIndexOf('/') + 1) || '<unknown>';
  const subcommand = argv.slice(1).find(argument => SUBCOMMAND.test(argument));
  return subcommand === undefined ? name : `${name} ${subcommand}`;
}

// ── The report as a person reads it ──────────────────────────────────────────────────────────────

type SessionWorkerPool = z.infer<typeof SessionWorkerPoolSchema>;

/** `pool of 2 · 2 threads observing 3, 2 sessions`, or that the main thread observes them all. */
export function describeSessionWorkerPool(pool: SessionWorkerPool): string {
  if (!pool.enabled)
    return 'off — every running session is observed on the main thread (sessionWorkers.enabled: false)';
  const size = `pool of ${String(pool.max)}`;
  if (pool.threads === 0) return `${size} · no thread running (no session is running)`;
  const spread = pool.sessionsPerThread.join(', ');
  return `${size} · ${String(pool.threads)} thread${pool.threads === 1 ? '' : 's'} observing ${spread} session${pool.sessionsPerThread.length === 1 && pool.sessionsPerThread[0] === 1 ? '' : 's'}`;
}

/** `launchd · ProcessType Interactive`, or what it means that it declares none. */
export function describeDaemonService(service: z.infer<typeof DaemonServiceFactsSchema>): string {
  if (service.manager !== 'launchd' || service.processType === undefined) return service.manager;
  const throttled = 'so macOS throttles the daemon — its next update or restart rewrites the job';
  if (service.processType === null) return `launchd · declares no ProcessType, ${throttled}`;
  return `launchd · ProcessType ${service.processType}${service.processType === 'Interactive' ? '' : `, ${throttled}`}`;
}

/** Rows of each table the text shows; `--json` carries all of them. */
const ROWS = 12;

const ms = (value: number): string =>
  value >= 1_000 ? `${(value / 1_000).toFixed(1)} s` : `${value >= 10 ? Math.round(value) : value.toFixed(1)} ms`;
const num = (value: number): string => (Number.isInteger(value) ? value.toLocaleString('en-US') : value.toFixed(1));
const pct = (share: number): string => `${Math.round(share * 100)}%`;
const hot = (entry: { share: number }, label: string): string => `  ${pct(entry.share).padStart(4)}  ${label}`;
const perMinute = (entry: { perMinute: number }): string => `  ${num(entry.perMinute).padStart(7)}/min  `;
const perSecond = (entry: { perSecond: number }): string => `  ${num(entry.perSecond).padStart(7)}/s  `;
/** Who started a command's children: ` · by turn watcher 300, fleet refresh 12`. */
const starters = (by: readonly { readonly activity: string; readonly count: number }[] | undefined): string =>
  by === undefined || by.length === 0
    ? ''
    : ` · by ${by.map(entry => `${entry.activity} ${num(entry.count)}`).join(', ')}`;
const wall = (stats: DurationStats): string =>
  `p50 ${ms(stats.p50Ms)} · p95 ${ms(stats.p95Ms)} · max ${ms(stats.maxMs)} · total ${ms(stats.totalMs)}`;

/** `fy daemon profile` as text: budgets broken first, then CPU, event loop, hottest code, children, timers, routes, files; busiest first, cut to the top rows. */
export function renderPerformanceReport(report: PerformanceReport): string {
  const lines: string[] = [];
  const { daemon, resources, eventLoop: loop } = report;
  lines.push(
    `Daemon profile — ${String(Math.round(report.windowMs / 1_000))} s · ${daemon.version} on ${daemon.platform}/${daemon.arch} (${daemon.runtime}) · up ${ms(daemon.uptimeSeconds * 1_000)}`,
  );
  if (report.fleet !== undefined)
    lines.push(`Fleet: ${String(report.fleet.sessions)} sessions, ${String(report.fleet.running)} running`);

  if (report.budgets.length > 0) {
    lines.push('', 'Budgets (an idle daemon)');
    for (const budget of [...report.budgets].sort((a, b) => Number(a.ok) - Number(b.ok)))
      lines.push(
        `  ${budget.ok ? 'ok  ' : 'OVER'}  ${budget.name}: ${num(budget.actual)} ${budget.unit} (limit ${num(budget.limit)})`,
      );
  }

  const { cpu, memory, syscalls, contextSwitches } = resources;
  lines.push(
    '',
    `CPU      ${num(cpu.percentOfCore)}% of one core · user ${ms(cpu.userMs)} · system ${ms(cpu.systemMs)}${
      cpu.childrenMs === undefined ? '' : ` · children ${ms(cpu.childrenMs)}`
    }`,
    `Memory   rss ${num(memory.rssMb.mean)} MB (max ${num(memory.rssMb.max)}) · heap ${num(memory.heapUsedMb.mean)} MB · external ${num(memory.externalMb.mean)} MB`,
  );
  if (syscalls !== undefined)
    lines.push(
      `Syscalls ${num(syscalls.perSecond)}/s read+write (${num(syscalls.reads)} reads, ${num(syscalls.writes)} writes)`,
    );
  lines.push(
    `Switches ${num(contextSwitches.voluntary)} voluntary · ${num(contextSwitches.involuntary)} involuntary`,
    '',
    `Event loop  lag p50 ${ms(loop.lag.p50Ms)} · p95 ${ms(loop.lag.p95Ms)} · max ${ms(loop.lag.maxMs)} · ${String(loop.blocksOver100Ms)} blocks over 100 ms (${String(loop.blocksOver250Ms)} over 250 ms), ${ms(loop.blockedMs)} blocked`,
  );
  for (const stall of loop.stalls.slice(0, 5)) {
    const during = stall.during.length === 0 ? 'no named work' : stall.during.join(', ');
    const hottest = stall.stacks[0];
    lines.push(
      `  ${ms(stall.durationMs)} at +${ms(stall.atOffsetMs)} during ${during}${hottest === undefined ? '' : ` — ${pct(hottest.share)} in ${hottest.stack}`}`,
    );
  }

  const profile = report.cpuProfile;
  if (profile.samples > 0) {
    lines.push('', `Hot functions — self time, of ${num(profile.samples)} samples`);
    for (const entry of profile.self.slice(0, ROWS)) lines.push(hot(entry, entry.frame));
    lines.push('Hot functions — including callees');
    for (const entry of profile.inclusive.slice(0, ROWS)) lines.push(hot(entry, entry.frame));
    lines.push('Hot stacks');
    for (const entry of profile.stacks.slice(0, 5)) lines.push(hot(entry, entry.stack));
  }

  const children = report.childProcesses;
  lines.push('', `Child processes  ${num(children.total)} (${num(children.perMinute)}/min)`);
  for (const entry of children.commands.slice(0, ROWS))
    lines.push(
      `${perMinute(entry)}${entry.command}${entry.synchronous > 0 ? ` (${String(entry.synchronous)} synchronous)` : ''} — ${wall(entry.wall)}${starters(entry.by)}`,
    );

  if (report.activities.length > 0) {
    lines.push('', 'Timers and background work — by total wall time');
    for (const entry of report.activities.slice(0, ROWS))
      lines.push(`  ${entry.name} — ${num(entry.perMinute)}/min · ${wall(entry.wall)}`);
  }

  if (report.routes.length > 0) {
    lines.push('', 'Routes — by total wall time');
    for (const entry of report.routes.slice(0, ROWS))
      lines.push(
        `  ${entry.route} — ${num(entry.perMinute)}/min · ${wall(entry.wall)}${entry.errors > 0 ? ` · ${String(entry.errors)} errors` : ''} · ${num(Math.round(entry.bytes.total / 1_024))} KB`,
      );
  }

  const files = report.fileOperations;
  lines.push('', `File operations (the state-home port)  ${num(files.total)} (${num(files.perSecond)}/s)`);
  for (const entry of files.top.slice(0, ROWS))
    lines.push(`${perSecond(entry)}${entry.operation} ${entry.path} — p95 ${ms(entry.wall.p95Ms)}`);

  if (report.service !== undefined) lines.push(`Service  ${describeDaemonService(report.service)}`);
  if (report.sessionWorkers !== undefined)
    lines.push('', `Session workers  ${describeSessionWorkerPool(report.sessionWorkers)}`);

  if (report.workers.length > 0) {
    lines.push('', 'Workers — requests in flight');
    for (const worker of report.workers) {
      lines.push(`  ${worker.name}: mean ${num(worker.inFlight.mean)} · max ${num(worker.inFlight.max)}`);
      const work = worker.work;
      if (work === undefined) continue;
      lines.push(
        `    ${num(work.jobs)} jobs (${num(work.perMinute)}/min) · ${wall(work.wall)} · ${num(work.fileReads)} files read · ${num(work.fetches)} requests · heap max ${num(work.heapMb.max)} MB`,
      );
      for (const entry of work.childProcesses.slice(0, ROWS))
        lines.push(`  ${perMinute(entry)}${entry.command}${starters(entry.by)} — p95 ${ms(entry.wall.p95Ms)}`);
    }
  }

  const trace = report.syscallTrace;
  if (trace !== undefined) {
    lines.push(
      '',
      `System calls (${trace.tool}, ${String(trace.seconds)} s)  ${num(trace.total)} (${num(trace.perSecond)}/s)`,
    );
    for (const entry of trace.top.slice(0, ROWS * 2)) lines.push(`${perSecond(entry)}${entry.call} ${entry.path}`);
    if (trace.executions.length > 0) {
      lines.push('  programs started:');
      for (const entry of trace.executions.slice(0, ROWS))
        lines.push(`  ${num(entry.count).padStart(7)}  ${entry.command}`);
    }
  }

  if (report.limitations.length > 0) {
    lines.push('', 'What this report cannot see');
    for (const limitation of report.limitations) lines.push(`  - ${limitation}`);
  }
  return lines.join('\n');
}
