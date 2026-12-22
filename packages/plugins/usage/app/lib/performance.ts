/** This browser's half of a performance report: every call the half makes by route pattern, long tasks and renders. */
import type { PluginClient } from '@ferretry/kernel/manifest';
import { DaemonCallError } from '../shell.ts';

export type RequestOutcome = number | 'failed' | 'aborted';
export interface RequestSample {
  readonly route: string;
  readonly at: number;
  readonly durationMs: number;
  readonly outcome: RequestOutcome;
  readonly bytesIn: number;
  readonly bytesOut: number;
}
export interface Timing {
  readonly count: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly maxMs: number;
}
export interface RouteStats extends Timing {
  readonly route: string;
  readonly perMinute: number;
  readonly bytesIn: number;
  readonly bytesOut: number;
  readonly failed: number;
}
export interface PwaPerformanceReport {
  readonly windowMs: number;
  readonly coveredMs: number;
  readonly requests: {
    readonly count: number;
    readonly perMinute: number;
    readonly bytesIn: number;
    readonly bytesOut: number;
    readonly failed: number;
  };
  readonly routes: readonly RouteStats[];
  readonly longTasks: {
    readonly observed: boolean;
    readonly count: number;
    readonly totalMs: number;
    readonly maxMs: number;
  };
  readonly renders: readonly (Timing & { readonly surface: string })[];
}

const RETAIN_MS = 60 * 60_000;
const MAX_SAMPLES = 20_000;
const rounded = (value: number): number => Math.round(value * 10) / 10;
const percentile = (sorted: readonly number[], fraction: number): number =>
  sorted.length === 0
    ? 0
    : (sorted[Math.min(sorted.length, Math.max(1, Math.ceil(fraction * sorted.length))) - 1] ?? 0);
const timing = (durations: readonly number[]): Timing => {
  const sorted = [...durations].sort((a, b) => a - b);
  return {
    count: sorted.length,
    p50Ms: rounded(percentile(sorted, 0.5)),
    p95Ms: rounded(percentile(sorted, 0.95)),
    maxMs: rounded(sorted.at(-1) ?? 0),
  };
};
const sum = (items: readonly number[]): number => items.reduce((total, item) => total + item, 0);
const groupBy = <T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> => {
  const groups = new Map<string, T[]>();
  for (const item of items) groups.set(key(item), [...(groups.get(key(item)) ?? []), item]);
  return groups;
};

/** Samples older than an hour or past 20,000 per kind are dropped, so a page left open grows nothing. */
class Log<T extends { readonly at: number }> {
  #items: T[] = [];
  add(item: T, now: number): void {
    this.#items.push(item);
    const oldest = now - RETAIN_MS;
    let drop = Math.max(0, this.#items.length - MAX_SAMPLES);
    while (drop < this.#items.length && (this.#items[drop]?.at ?? now) < oldest) drop += 1;
    if (drop > 0) this.#items.splice(0, drop);
  }
  since(from: number): T[] {
    return this.#items.filter(item => item.at >= from);
  }
  clear(): void {
    this.#items = [];
  }
}

export class PerformanceRecorder {
  readonly clock: { readonly now: () => number };
  readonly #requests = new Log<RequestSample>();
  readonly #longTasks = new Log<{ at: number; durationMs: number }>();
  readonly #renders = new Log<{ at: number; surface: string; durationMs: number }>();
  #startedAt: number;
  #longTasksObserved = false;

  constructor(clock: { readonly now: () => number }) {
    this.clock = clock;
    this.#startedAt = clock.now();
  }
  /** Forgets everything so far: a recording starts from nothing. */
  start(): void {
    for (const log of [this.#requests, this.#longTasks, this.#renders]) log.clear();
    this.#startedAt = this.clock.now();
  }
  recordRequest(sample: RequestSample): void {
    this.#requests.add(sample, this.clock.now());
  }
  observingLongTasks(): void {
    this.#longTasksObserved = true;
  }
  recordLongTask(at: number, durationMs: number): void {
    this.#longTasks.add({ at, durationMs }, this.clock.now());
  }
  recordRender(surface: string, durationMs: number): void {
    const at = this.clock.now();
    this.#renders.add({ at, surface, durationMs }, at);
  }

  report(windowMs: number): PwaPerformanceReport {
    const now = this.clock.now();
    const from = Math.max(now - windowMs, this.#startedAt);
    const coveredMs = Math.max(0, now - from);
    const perMinute = (count: number): number => (coveredMs <= 0 ? 0 : rounded(count / (coveredMs / 60_000)));
    const requests = this.#requests.since(from);
    const routes = [...groupBy(requests, sample => sample.route)]
      .map(([route, samples]): RouteStats => {
        const failed = samples.filter(s => typeof s.outcome !== 'number' || s.outcome >= 500).length;
        return {
          route,
          ...timing(samples.map(s => s.durationMs)),
          perMinute: perMinute(samples.length),
          bytesIn: sum(samples.map(s => s.bytesIn)),
          bytesOut: sum(samples.map(s => s.bytesOut)),
          failed,
        };
      })
      .sort((a, b) => b.count - a.count || a.route.localeCompare(b.route));
    const longTasks = this.#longTasks.since(from).map(task => task.durationMs);
    return {
      windowMs,
      coveredMs: Math.round(coveredMs),
      requests: {
        count: requests.length,
        perMinute: perMinute(requests.length),
        bytesIn: sum(routes.map(r => r.bytesIn)),
        bytesOut: sum(routes.map(r => r.bytesOut)),
        failed: sum(routes.map(r => r.failed)),
      },
      routes,
      longTasks: {
        observed: this.#longTasksObserved,
        count: longTasks.length,
        totalMs: rounded(sum(longTasks)),
        maxMs: rounded(Math.max(0, ...longTasks)),
      },
      renders: [...groupBy(this.#renders.since(from), render => render.surface)]
        .map(([surface, list]) => ({ surface, ...timing(list.map(r => r.durationMs)) }))
        .sort((a, b) => b.p95Ms - a.p95Ms || a.surface.localeCompare(b.surface)),
    };
  }
}

// ── What a request is named by: its path with every identifier replaced, so a report names routes, never people's things.
const NAMED_MEMBERS = new Set(['browsers', 'profiles', 'runtimes', 'secrets', 'skills', 'terminals']);
const ROUTE_WORD = /^(?:[a-z][a-z-]{0,39}|v\d{1,2})$/u;
const MAX_SEGMENTS = 8;

export const routePattern = (method: string, url: string): string => {
  let pathname: string;
  try {
    pathname = new URL(url, 'http://route.invalid').pathname;
  } catch {
    return `${method.toUpperCase()} :unparsed`;
  }
  const segments = pathname.split('/').filter(segment => segment.length > 0);
  const kept = segments.slice(0, MAX_SEGMENTS).map((segment, index) => {
    const named = NAMED_MEMBERS.has(segments[index - 1] ?? '') && segment !== 'control';
    return !named && ROUTE_WORD.test(segment) ? segment : ':id';
  });
  if (segments.length > MAX_SEGMENTS) kept.push('…');
  return `${method.toUpperCase()} /${kept.join('/')}`;
};

// ── The wire: bytes in and out of every call.
export const jsonBytes = (value: unknown): number => {
  if (value === undefined || value === null) return 0;
  try {
    return new TextEncoder().encode(JSON.stringify(value) ?? '').length;
  } catch {
    return 0;
  }
};

/** The same client, every call timed into `recorder`. */
export const recordingClient = <Client extends Pick<PluginClient, 'call'>>(
  client: Client,
  recorder: PerformanceRecorder,
): Client =>
  ({
    ...client,
    call: async <Answer = unknown>(route: string, init?: Parameters<PluginClient['call']>[1]): Promise<Answer> => {
      const space = route.indexOf(' ');
      const pattern = routePattern(route.slice(0, space), route.slice(space + 1));
      const at = recorder.clock.now();
      const sample = (outcome: RequestOutcome, bytesIn: number): RequestSample => ({
        route: pattern,
        at,
        durationMs: recorder.clock.now() - at,
        outcome,
        bytesIn,
        bytesOut: jsonBytes(init?.body),
      });
      try {
        const answer = await client.call<Answer>(route, init);
        recorder.recordRequest(sample(200, jsonBytes(answer)));
        return answer;
      } catch (error) {
        recorder.recordRequest(sample(error instanceof DaemonCallError ? error.status : 'failed', 0));
        throw error;
      }
    },
  }) as Client;

/** Long tasks (main thread busy ≥ 50 ms) into the recorder, where the browser reports them. */
export const observeLongTasks = (recorder: PerformanceRecorder): (() => void) => {
  const Observer = globalThis.PerformanceObserver;
  if (Observer?.supportedEntryTypes?.includes('longtask') !== true) return () => undefined;
  recorder.observingLongTasks();
  const observer = new Observer(list => {
    for (const entry of list.getEntries()) recorder.recordLongTask(entry.startTime, entry.duration);
  });
  observer.observe({ type: 'longtask', buffered: true });
  return () => observer.disconnect();
};

// ── The report as text, beside the machine's own.
export const durationText = (ms: number): string => {
  const seconds = Math.round(ms / 1_000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return seconds % 60 === 0 ? `${minutes} min` : `${minutes} min ${seconds % 60} s`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 === 0 ? `${hours} h` : `${hours} h ${minutes % 60} min`;
};
export const bytesText = (bytes: number): string =>
  bytes < 1_024
    ? `${bytes} B`
    : bytes < 1_048_576
      ? `${(bytes / 1_024).toFixed(1)} KB`
      : `${(bytes / 1_048_576).toFixed(1)} MB`;
const msText = (value: number): string => `${Math.round(value)} ms`;

const table = (rows: readonly (readonly string[])[]): string[] => {
  const widths = (rows[0] ?? []).map((_, column) => Math.max(...rows.map(row => (row[column] ?? '').length)));
  return rows.map(row =>
    row
      .map((cell, column) => (column === 0 ? cell.padEnd(widths[column] ?? 0) : cell.padStart(widths[column] ?? 0)))
      .join('  ')
      .trimEnd(),
  );
};

export const renderPwaPerformanceReport = (report: PwaPerformanceReport, maxRoutes = 20): string => {
  const { requests, longTasks } = report;
  const covered =
    report.coveredMs < report.windowMs - 1_000
      ? `last ${durationText(report.windowMs)} (recorded ${durationText(report.coveredMs)} of it)`
      : `last ${durationText(report.windowMs)}`;
  const hidden = report.routes.length - maxRoutes;
  const lines = [
    `This browser — ${covered}`,
    `Requests: ${requests.count} (${requests.perMinute.toFixed(1)}/min), ${bytesText(requests.bytesIn)} in, ${bytesText(requests.bytesOut)} out, ${requests.failed} failed`,
  ];
  if (report.routes.length > 0)
    lines.push(
      '',
      ...table([
        ['Route', 'Count', '/min', 'p50', 'p95', 'Max', 'In', 'Failed'],
        ...report.routes
          .slice(0, maxRoutes)
          .map(r => [
            r.route,
            String(r.count),
            r.perMinute.toFixed(1),
            msText(r.p50Ms),
            msText(r.p95Ms),
            msText(r.maxMs),
            bytesText(r.bytesIn),
            String(r.failed),
          ]),
      ]),
    );
  if (hidden > 0) lines.push(`… and ${hidden} more route${hidden === 1 ? '' : 's'}`);
  lines.push(
    '',
    longTasks.observed
      ? `Long tasks (main thread busy ≥ 50 ms): ${longTasks.count}${
          longTasks.count === 0 ? '' : `, ${msText(longTasks.totalMs)} in all, longest ${msText(longTasks.maxMs)}`
        }`
      : 'Long tasks: not reported by this browser',
  );
  if (report.renders.length > 0)
    lines.push(
      '',
      ...table([
        ['Render', 'Count', 'p50', 'p95', 'Max'],
        ...report.renders.map(r => [r.surface, String(r.count), msText(r.p50Ms), msText(r.p95Ms), msText(r.maxMs)]),
      ]),
    );
  return lines.join('\n');
};
