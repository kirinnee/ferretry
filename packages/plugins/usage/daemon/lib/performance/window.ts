import type { PerformanceReport } from '../../../contract/index.ts';

type GaugeStats = PerformanceReport['resources']['memory']['rssMb'];
type DurationStats = PerformanceReport['routes'][number]['wall'];

/** One stack frame of a sample, as the runtime's profiler reported it. */
export interface StackFrame {
  readonly name: string;
  /** The script it is in; absent for the runtime's own native frames. */
  readonly url?: string;
  readonly line?: number;
}
/** One sample of the main thread's JavaScript stack, innermost frame first. */
export interface StackSample {
  readonly frames: readonly StackFrame[];
}
/** One period during which the event loop could not run anything, with the work in flight at some instant of it. */
export interface LoopStall {
  readonly atMs: number;
  readonly durationMs: number;
  readonly during: readonly string[];
}

/** Two decimals: enough to tell 0.04 ms from 0.4 ms, few enough to read. */
export const round = (value: number): number => Math.round(value * 100) / 100;
/** `count` events over `windowMs`, per `unitMs`. */
export const rate = (count: number, windowMs: number, unitMs: number): number =>
  windowMs <= 0 ? 0 : round((count * unitMs) / windowMs);

/** The nearest-rank percentile of an ascending list; zero for an empty one. */
const percentile = (sorted: readonly number[], fraction: number): number =>
  sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1))] ?? 0;

/** Past this many durations the count, total and maximum stay exact and the percentiles come from a fixed-size sample. */
const SAMPLE_LIMIT = 2_048;

/** A set of durations; replacement past the limit is deterministic, so a report is reproducible from the same inputs. */
class Durations {
  count = 0;
  total = 0;
  #max = 0;
  readonly #kept: number[] = [];

  add(ms: number): void {
    const value = Math.max(0, ms);
    this.count += 1;
    this.total += value;
    this.#max = Math.max(this.#max, value);
    if (this.#kept.length < SAMPLE_LIMIT) this.#kept.push(value);
    else this.#kept[this.count % SAMPLE_LIMIT] = value;
  }

  stats(): DurationStats {
    const sorted = [...this.#kept].sort((a, b) => a - b);
    return {
      totalMs: round(this.total),
      p50Ms: round(percentile(sorted, 0.5)),
      p95Ms: round(percentile(sorted, 0.95)),
      maxMs: round(this.#max),
    };
  }
}

/** A gauge read several times through a window. */
export class Gauge {
  #values: number[] = [];
  add(value: number): void {
    this.#values.push(value);
  }
  stats(): GaugeStats {
    if (this.#values.length === 0) return { min: 0, mean: 0, max: 0 };
    const sum = this.#values.reduce((total, value) => total + value, 0);
    return {
      min: round(Math.min(...this.#values)),
      mean: round(sum / this.#values.length),
      max: round(Math.max(...this.#values)),
    };
  }
}

const BLOCK_100_MS = 100;
const BLOCK_250_MS = 250;
const STALL_LIMIT = 10;
const STACK_DEPTH = 8;
/** How many of each table a report carries: enough to rank, few enough to read. */
const TOP = 25;
const STARTERS = 3;
/** What a child started outside any labelled work is attributed to, and what the kernel does not name of a file operation. */
const UNLABELLED = '(no named work)';
const UNNAMED_PATH = '(path not reported)';

/** One frame as a report names it: `name (daemon/src/lib/transcript/claude.ts:300)`. */
function describeFrame(frame: StackFrame): string {
  const name = frame.name === '' ? '(anonymous)' : frame.name;
  if (frame.url === undefined || frame.url === '') return name;
  const packages = frame.url.lastIndexOf('packages/');
  const file = packages >= 0 ? frame.url.slice(packages + 'packages/'.length) : frame.url;
  return frame.line === undefined ? `${name} (${file})` : `${name} (${file}:${String(frame.line)})`;
}

const bump = (map: Map<string, number>, key: string): void => void map.set(key, (map.get(key) ?? 0) + 1);
const ranked = <T>(entries: readonly T[], weight: (entry: T) => number): T[] =>
  [...entries].sort((a, b) => weight(b) - weight(a)).slice(0, TOP);

/** Everything one profile window has seen, folded as it arrives; the tables are ranked when it ends. */
export class Window {
  readonly #lags: number[] = [];
  readonly #stalls: LoopStall[] = [];
  readonly #routes = new Map<string, { wall: Durations; errors: number; bytes: number; maxBytes: number }>();
  readonly #children = new Map<string, { started: number; wall: Durations }>();
  readonly #files = new Map<string, Durations>();
  readonly #self = new Map<string, number>();
  readonly #inclusive = new Map<string, number>();
  readonly #stacks = new Map<string, number>();
  #samples = 0;
  #blocks100 = 0;
  #blocks250 = 0;
  #blockedMs = 0;

  constructor(readonly startedAtMs: number) {}

  loopTick(lagMs: number): void {
    this.#lags.push(lagMs);
    if (lagMs >= BLOCK_100_MS) {
      this.#blocks100 += 1;
      this.#blockedMs += lagMs;
    }
    if (lagMs >= BLOCK_250_MS) this.#blocks250 += 1;
  }

  stall(stall: LoopStall): void {
    this.#stalls.push(stall);
  }

  route(route: string, wallMs: number, status: number, bytes: number): void {
    const entry = this.#routes.get(route) ?? { wall: new Durations(), errors: 0, bytes: 0, maxBytes: 0 };
    this.#routes.set(route, entry);
    entry.wall.add(wallMs);
    if (status >= 400) entry.errors += 1;
    entry.bytes += bytes;
    entry.maxBytes = Math.max(entry.maxBytes, bytes);
  }

  childStarted(command: string): void {
    this.#child(command).started += 1;
  }

  childExited(command: string, wallMs: number): void {
    this.#child(command).wall.add(wallMs);
  }

  fileOperation(operation: string, wallMs: number): void {
    const series = this.#files.get(operation) ?? new Durations();
    this.#files.set(operation, series);
    series.add(wallMs);
  }

  samples(samples: readonly StackSample[]): void {
    for (const sample of samples) {
      const frames = sample.frames.map(describeFrame);
      const top = frames[0];
      if (top === undefined) continue;
      this.#samples += 1;
      bump(this.#self, top);
      for (const frame of new Set(frames)) bump(this.#inclusive, frame);
      bump(this.#stacks, frames.slice(0, STACK_DEPTH).join(' ← '));
    }
  }

  #child(command: string): { started: number; wall: Durations } {
    const entry = this.#children.get(command) ?? { started: 0, wall: new Durations() };
    this.#children.set(command, entry);
    return entry;
  }

  /** The window's ranked tables over `windowMs`. */
  tables(
    windowMs: number,
  ): Pick<PerformanceReport, 'eventLoop' | 'cpuProfile' | 'routes' | 'childProcesses' | 'fileOperations'> {
    const lags = [...this.#lags].sort((a, b) => a - b);
    const hot = (counts: ReadonlyMap<string, number>) =>
      [...counts]
        .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
        .slice(0, TOP)
        .map(([frame, samples]) => ({
          frame,
          samples,
          share: this.#samples === 0 ? 0 : round(samples / this.#samples),
        }));
    const childTotal = [...this.#children.values()].reduce((sum, entry) => sum + entry.started, 0);
    const fileTotal = [...this.#files.values()].reduce((sum, series) => sum + series.count, 0);
    return {
      eventLoop: {
        ticks: lags.length,
        lag: {
          p50Ms: round(percentile(lags, 0.5)),
          p95Ms: round(percentile(lags, 0.95)),
          maxMs: round(lags.at(-1) ?? 0),
        },
        blocksOver100Ms: this.#blocks100,
        blocksOver250Ms: this.#blocks250,
        blockedMs: round(this.#blockedMs),
        stalls: [...this.#stalls]
          .sort((a, b) => b.durationMs - a.durationMs)
          .slice(0, STALL_LIMIT)
          .map(stall => ({
            atOffsetMs: Math.max(0, round(stall.atMs - this.startedAtMs)),
            durationMs: round(stall.durationMs),
            during: [...stall.during],
            stacks: [],
          })),
      },
      cpuProfile: {
        samples: this.#samples,
        self: hot(this.#self),
        inclusive: hot(this.#inclusive),
        stacks: hot(this.#stacks).map(({ frame, ...rest }) => ({ stack: frame, ...rest })),
      },
      routes: ranked(
        [...this.#routes].map(([route, entry]) => ({
          route,
          count: entry.wall.count,
          perMinute: rate(entry.wall.count, windowMs, 60_000),
          errors: entry.errors,
          wall: entry.wall.stats(),
          bytes: { total: entry.bytes, max: entry.maxBytes },
        })),
        entry => entry.wall.totalMs,
      ),
      childProcesses: {
        total: childTotal,
        perMinute: rate(childTotal, windowMs, 60_000),
        commands: ranked(
          [...this.#children].map(([command, entry]) => ({
            command,
            count: entry.started,
            perMinute: rate(entry.started, windowMs, 60_000),
            synchronous: 0,
            wall: entry.wall.stats(),
            by: entry.started === 0 ? [] : [{ activity: UNLABELLED, count: entry.started }].slice(0, STARTERS),
          })),
          entry => entry.count,
        ),
      },
      fileOperations: {
        total: fileTotal,
        perSecond: rate(fileTotal, windowMs, 1_000),
        top: ranked(
          [...this.#files].map(([operation, series]) => ({
            operation,
            path: UNNAMED_PATH,
            count: series.count,
            perSecond: rate(series.count, windowMs, 1_000),
            wall: series.stats(),
          })),
          entry => entry.count,
        ),
      },
    };
  }
}
