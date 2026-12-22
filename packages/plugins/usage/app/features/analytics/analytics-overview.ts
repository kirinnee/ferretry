/**
 * The overview, folded in the browser from per-session rows across every machine that answered, because a daemon's `sum`
 * over a group with an unpriced session comes back unknown. Unknown is never zero: a row without a figure adds nothing
 * to it and one to its unknown count; an empty day is a known zero; a session is a machine's session (rows key on both).
 */
import { analyticsAxisTicks } from '@ferretry/app/ui';
import type { AnalyticsRawSession, AnalyticsResponse } from '../../../contract/index.ts';
import { normalizeAnalyticsResponse } from '../../../contract/index.ts';

export const ANALYTICS_RANGES = [7, 14, 30] as const;
export type AnalyticsRange = (typeof ANALYTICS_RANGES)[number];
export const DEFAULT_ANALYTICS_RANGE: AnalyticsRange = 14;
export const ANALYTICS_BUCKETINGS = ['day', 'week'] as const;
export type AnalyticsBucketing = (typeof ANALYTICS_BUCKETINGS)[number];
export const OVERVIEW_METRICS = ['cost', 'tokens', 'turns', 'active'] as const;
export type OverviewMetric = (typeof OVERVIEW_METRICS)[number];
export const TOP_SESSION_ORDERS = ['tokens', 'duration', 'cost'] as const;
export type TopSessionOrder = (typeof TOP_SESSION_ORDERS)[number];
export const OVERVIEW_SPLITS = ['model', 'runtime', 'machine', 'project', 'purpose'] as const;
export type OverviewSplit = (typeof OVERVIEW_SPLITS)[number];

/** The four kinds add up to a session's total; `input` is what was neither read from nor written to the cache. */
export const TOKEN_KINDS = ['input', 'output', 'cacheRead', 'cacheWrite'] as const;
export type TokenKind = (typeof TOKEN_KINDS)[number];
export type TokenKinds = Readonly<Record<TokenKind, number>>;
export const TOKEN_KIND_LABELS: Readonly<Record<TokenKind, string>> = {
  input: 'Input',
  output: 'Output',
  cacheRead: 'Cache read',
  cacheWrite: 'Cache write',
};

// ── Days.
const DAY_MS = 86_400_000;
export const utcDay = (instant: Date): string => instant.toISOString().slice(0, 10);

/** Every day in the window, oldest first, ending with the day `now` falls on in `timeZone` (UTC when none). */
export const analyticsRangeDays = (range: number, now: Date, timeZone?: string): readonly string[] => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: timeZone ?? 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(now)
      .map(part => [part.type, part.value]),
  );
  const today = Date.parse(`${parts.year}-${parts.month}-${parts.day}T00:00:00Z`);
  return Array.from({ length: range }, (_, index) => utcDay(new Date(today - (range - 1 - index) * DAY_MS)));
};

/** The Monday that starts the ISO week a day falls in. */
export const weekStart = (day: string): string => {
  const instant = new Date(`${day}T00:00:00Z`);
  return utcDay(new Date(instant.getTime() - ((instant.getUTCDay() + 6) % 7) * DAY_MS));
};

/** A glob on the `day` label per calendar month the window touches: it keeps a long history out of every request. */
export const analyticsMonthGlobs = (days: readonly string[]): readonly string[] => [
  ...new Set(days.map(day => `${day.slice(0, 7)}-*`)),
];

// ── Rows.
export interface OverviewMachine {
  readonly daemonId: string;
  readonly name: string;
}

export interface OverviewRow {
  readonly id: string;
  readonly daemonId: string;
  readonly machine: string;
  readonly label: string | null;
  readonly runtime: string | null;
  readonly model: string | null;
  readonly project: string | null;
  readonly purpose: string | null;
  readonly parent: string | null;
  readonly tree: string;
  readonly day: string | null;
  readonly costMicros: number | null;
  readonly tokens: TokenKinds | null;
  readonly turns: number | null;
  readonly activeMs: number | null;
  readonly wallMs: number | null;
}

/** The last path segment of a working directory: the project a person would name. */
export const projectName = (cwd: string | null): string | null =>
  cwd
    ?.split(/[\\/]/u)
    .filter(segment => segment !== '')
    .at(-1) ?? null;

/** A daemon row as the overview's, tagged with the machine as the app names it (two hosts may share a hostname). */
export const overviewRow = (row: AnalyticsRawSession, machine: OverviewMachine): OverviewRow => {
  const {
    inputTokens: input,
    outputTokens: output,
    cachedInputTokens: cacheRead,
    cacheWriteInputTokens: cacheWrite,
  } = row;
  return {
    id: row.id,
    daemonId: machine.daemonId,
    machine: machine.name,
    label: row.label,
    runtime: row.agent,
    model: row.model,
    project: projectName(row.cwd),
    purpose: row.purpose ?? null,
    parent: row.parent,
    tree: row.tree ?? row.id,
    day: row.day,
    costMicros: row.equivalentApiCostUsdMicros,
    tokens:
      input === null || output === null || cacheRead === null || cacheWrite === null
        ? null
        : { input, output, cacheRead, cacheWrite },
    turns: row.turns,
    activeMs: row.activeDurationMs,
    wallMs: row.durationMs,
  };
};

// ── Totals: every figure with the count of sessions it leaves out.
interface Sum {
  readonly value: number;
  readonly unknown: number;
}
const sum = (rows: readonly OverviewRow[], pick: (row: OverviewRow) => number | null): Sum => {
  const known = rows.map(pick).filter((value): value is number => value !== null);
  return { value: known.reduce((total, value) => total + value, 0), unknown: rows.length - known.length };
};

export interface OverviewTotals {
  readonly sessions: number;
  readonly costMicros: number;
  readonly unpriced: number;
  readonly tokens: TokenKinds;
  readonly tokensUnknown: number;
  readonly turns: number;
  readonly turnsUnknown: number;
  readonly activeMs: number;
  readonly activeUnknown: number;
  /** Turns of the sessions whose active time is known: the denominator of time per turn. */
  readonly activeTurns: number;
  readonly wallMs: number;
  readonly wallUnknown: number;
}

export const tokenTotal = (tokens: TokenKinds): number =>
  tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;

export const overviewTotals = (rows: readonly OverviewRow[]): OverviewTotals => {
  const cost = sum(rows, row => row.costMicros);
  const turns = sum(rows, row => row.turns);
  const active = sum(rows, row => row.activeMs);
  const wall = sum(rows, row => row.wallMs);
  return {
    sessions: rows.length,
    costMicros: cost.value,
    unpriced: cost.unknown,
    tokens: Object.fromEntries(
      TOKEN_KINDS.map(kind => [kind, rows.reduce((total, row) => total + (row.tokens?.[kind] ?? 0), 0)]),
    ) as TokenKinds,
    tokensUnknown: rows.filter(row => row.tokens === null).length,
    turns: turns.value,
    turnsUnknown: turns.unknown,
    activeMs: active.value,
    activeUnknown: active.unknown,
    activeTurns: rows.reduce((total, row) => total + (row.activeMs === null ? 0 : (row.turns ?? 0)), 0),
    wallMs: wall.value,
    wallUnknown: wall.unknown,
  };
};

/** The chosen metric of a set of totals in display units (dollars, tokens, turns, seconds) and how many it leaves out. */
export const metricReading = (totals: OverviewTotals, metric: OverviewMetric): Sum =>
  ({
    cost: { value: totals.costMicros / 1_000_000, unknown: totals.unpriced },
    tokens: { value: tokenTotal(totals.tokens), unknown: totals.tokensUnknown },
    turns: { value: totals.turns, unknown: totals.turnsUnknown },
    active: { value: totals.activeMs / 1000, unknown: totals.activeUnknown },
  })[metric];

/** A day or a week; `countedSessions` is the daemon's own count where a read was partial. */
export interface OverviewBucket {
  readonly key: string;
  readonly totals: OverviewTotals;
  /** Some machine could list this bucket only in part, so its figures are a lower bound. */
  readonly partial: boolean;
  readonly countedSessions: number;
}
export interface OverviewGroup {
  readonly key: string;
  readonly totals: OverviewTotals;
}
/** One session tree on one machine: the session somebody started and every child it spawned. */
export interface OverviewTopSession {
  readonly id: string;
  readonly daemonId: string;
  readonly machine: string;
  readonly label: string | null;
  readonly runtime: string | null;
  readonly project: string | null;
  readonly model: string | null;
  readonly children: number;
  readonly totals: OverviewTotals;
}
/** A day that was read only in part because it held too many rows for one read. */
export interface AnalyticsPartialDay {
  readonly day: string;
  readonly daemonId?: string;
  /** How many sessions the daemon counted that day, listed or not. */
  readonly sessions: number;
  readonly unpriced: number;
}
export interface AnalyticsOverview {
  readonly days: readonly OverviewBucket[];
  readonly totals: OverviewTotals;
  readonly partialDays: number;
  readonly rows: readonly OverviewRow[];
  readonly topSessions: readonly OverviewTopSession[];
}

/** Groups in first-seen order. (`Map.groupBy` is missing from Safari before 17.4.) */
const groupBy = <T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> => {
  const groups = new Map<string, T[]>();
  for (const item of items) groups.set(key(item), [...(groups.get(key(item)) ?? []), item]);
  return groups;
};

/** Rows outside `days` are ignored, so a month-wide read can be passed as it came back. */
export const analyticsOverview = (
  days: readonly string[],
  rows: readonly OverviewRow[],
  partial: readonly AnalyticsPartialDay[] = [],
): AnalyticsOverview => {
  const window = new Set(days);
  const inWindow = [
    ...new Map(
      rows.filter(row => row.day !== null && window.has(row.day)).map(row => [`${row.daemonId}\n${row.id}`, row]),
    ).values(),
  ];
  const byDay = groupBy(inWindow, row => row.day as string);
  const buckets = days.map((day): OverviewBucket => {
    const listed = byDay.get(day) ?? [];
    const counted = partial.filter(entry => entry.day === day);
    // A partial day's session count is the daemon's own, which the list falls short of.
    const short = counted.reduce((total, entry) => {
      const here = listed.filter(row => entry.daemonId === undefined || row.daemonId === entry.daemonId);
      return total + Math.max(0, entry.sessions - here.length);
    }, 0);
    return {
      key: day,
      totals: overviewTotals(listed),
      partial: counted.length > 0,
      countedSessions: listed.length + short,
    };
  });
  const topSessions = [...groupBy(inWindow, row => `${row.daemonId}\n${row.tree}`).values()].map(members => {
    const tree = (members[0] as OverviewRow).tree;
    const root = members.find(member => member.id === tree) ?? (members[0] as OverviewRow);
    return {
      id: tree,
      daemonId: root.daemonId,
      machine: root.machine,
      label: root.label,
      runtime: root.runtime,
      project: root.project,
      model: root.model,
      children: members.filter(member => member.id !== tree).length,
      totals: overviewTotals(members),
    };
  });
  return {
    days: buckets,
    totals: overviewTotals(inWindow),
    partialDays: buckets.filter(bucket => bucket.partial).length,
    rows: inWindow,
    topSessions,
  };
};

/** Days folded into ISO weeks (Monday first); a week the window cuts keeps only its days. */
export const overviewWeeks = (
  days: readonly OverviewBucket[],
  rows: readonly OverviewRow[],
): readonly OverviewBucket[] => {
  const rowsByWeek = groupBy(rows, row => weekStart(row.day as string));
  return [...groupBy(days, bucket => weekStart(bucket.key))].map(([key, members]) => ({
    key,
    totals: overviewTotals(rowsByWeek.get(key) ?? []),
    partial: members.some(member => member.partial),
    countedSessions: members.reduce((total, member) => total + member.countedSessions, 0),
  }));
};

const SPLITS: Readonly<Record<OverviewSplit, readonly [(row: OverviewRow) => string | null, string]>> = {
  model: [row => row.model, 'unknown model'],
  runtime: [row => row.runtime, 'unknown runtime'],
  machine: [row => row.machine, 'unknown machine'],
  project: [row => row.project, 'no project'],
  purpose: [row => row.purpose, 'Unlabelled'],
};

/** The rows grouped by one label, largest first by `metric`; a fully unknown group sorts last. */
export const overviewGroups = (
  rows: readonly OverviewRow[],
  split: OverviewSplit,
  metric: OverviewMetric,
): readonly OverviewGroup[] => {
  const [key, unknown] = SPLITS[split];
  return [...groupBy(rows, row => key(row) ?? unknown)]
    .map(([name, members]) => ({ key: name, totals: overviewTotals(members) }))
    .sort((left, right) => {
      const a = metricReading(left.totals, metric);
      const b = metricReading(right.totals, metric);
      return b.value - a.value || a.unknown - b.unknown || left.key.localeCompare(right.key);
    });
};

/** What a top session is ranked and shown by, or `null` when none of its sessions has one: unknown, never zero. */
export const topSessionValue = ({ totals }: OverviewTopSession, order: TopSessionOrder): number | null => {
  const { unknown, value } = {
    tokens: { unknown: totals.tokensUnknown, value: tokenTotal(totals.tokens) },
    duration: { unknown: totals.activeUnknown, value: totals.activeMs / 1000 },
    cost: { unknown: totals.unpriced, value: totals.costMicros / 1_000_000 },
  }[order];
  return unknown === totals.sessions ? null : value;
};

export const rankTopSessions = (
  sessions: readonly OverviewTopSession[],
  order: TopSessionOrder,
): readonly OverviewTopSession[] =>
  [...sessions].sort((left, right) => {
    const a = topSessionValue(left, order);
    const b = topSessionValue(right, order);
    if (a === null || b === null) return a === b ? left.id.localeCompare(right.id) : a === null ? 1 : -1;
    return b - a || left.id.localeCompare(right.id);
  });

// ── The session pane's split: priced cost per model, most expensive first (unpriced rows are counted by the caller).
export interface AnalyticsModelShare {
  readonly model: string;
  readonly costMicros: number;
  readonly sessions: number;
}

export const analyticsModelShares = (rows: readonly AnalyticsRawSession[]): readonly AnalyticsModelShare[] => {
  const shares = new Map<string, AnalyticsModelShare>();
  for (const row of rows) {
    const cost = row.equivalentApiCostUsdMicros;
    if (cost === null) continue;
    const model = row.model ?? 'unknown model';
    const share = shares.get(model) ?? { model, costMicros: 0, sessions: 0 };
    shares.set(model, { model, costMicros: share.costMicros + cost, sessions: share.sessions + 1 });
  }
  return [...shares.values()].sort(
    (left, right) => right.costMicros - left.costMicros || left.model.localeCompare(right.model),
  );
};

// ── Spelling.
const USD = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const USD_WHOLE = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const COMPACT = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const COUNT = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

/** Dollars to the cent; a positive amount below a cent says so instead of rounding to $0.00. */
export const formatUsd = (micros: number): string =>
  micros > 0 && micros < 5_000 ? '<$0.01' : USD.format(micros / 1_000_000);
export const formatDollars = (dollars: number): string => formatUsd(Math.round(dollars * 1_000_000));
export const formatAxisUsd = (dollars: number): string =>
  Number.isInteger(dollars) ? USD_WHOLE.format(dollars) : USD.format(dollars);
/** 144M, 10.8M, 950K: the size of a token count rather than its digits. */
export const formatTokens = (tokens: number): string => COMPACT.format(tokens);
export const formatCount = (count: number): string => COUNT.format(count);

/** `42s`, `7m 05s`, `3h 12m`, `2d 4h`: two units at most, the second padded so a column lines up. */
export const formatDuration = (seconds: number): string => {
  const whole = Math.round(Math.max(0, seconds));
  const pad = (value: number): string => String(value).padStart(2, '0');
  if (whole < 60) return `${whole}s`;
  if (whole < 3600) return `${Math.floor(whole / 60)}m ${pad(whole % 60)}s`;
  if (whole < 86_400) return `${Math.floor(whole / 3600)}h ${pad(Math.floor((whole % 3600) / 60))}m`;
  return `${Math.floor(whole / 86_400)}d ${Math.floor((whole % 86_400) / 3600)}h`;
};

/** An axis label for seconds: whole hours, minutes or seconds, whichever the tick is a whole number of. */
export const formatAxisDuration = (seconds: number): string => {
  if (seconds === 0) return '0';
  if (seconds % 3600 === 0) return `${seconds / 3600}h`;
  return seconds % 60 === 0 ? `${seconds / 60}m` : `${seconds}s`;
};

/** Round axis ticks for seconds: steps of whole minutes or hours, so `formatAxisDuration` stays whole. */
export const durationAxisTicks = (maxSeconds: number): readonly number[] => {
  const unit = maxSeconds >= 3 * 3600 ? 3600 : maxSeconds >= 180 ? 60 : 1;
  return analyticsAxisTicks(maxSeconds / unit).map(tick => Math.round(tick * unit));
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
/** `2026-10-13` as "13 Oct". */
export const formatDay = (day: string): string => {
  const [, month, date] = day.split('-');
  return `${Number(date)} ${MONTHS[Number(month) - 1] ?? month}`;
};
export const formatWeek = (monday: string): string => `wk ${formatDay(monday)}`;

export const formatMetric = (metric: OverviewMetric, value: number): string =>
  ({ cost: formatDollars, tokens: formatTokens, turns: formatCount, active: formatDuration })[metric](value);

// ── Reading a window from a machine: a month at a time, a day at a time when a month came back cut short.
export type AnalyticsQueryRead = (query: string) => Promise<AnalyticsResponse>;
export interface AnalyticsWindowRead {
  readonly rows: readonly AnalyticsRawSession[];
  readonly partial: readonly AnalyticsPartialDay[];
}
export interface MachineWindowRead {
  readonly rows: readonly OverviewRow[];
  readonly partial: readonly AnalyticsPartialDay[];
}

export const analyticsDayQuery = (value: string): string => `{day=${JSON.stringify(value)}}`;

const readRaw = async (read: AnalyticsQueryRead, query: string) => {
  const response = await read(query);
  if (response.kind !== 'raw') throw new Error(`expected session rows for ${query}`);
  return normalizeAnalyticsResponse(response);
};

/** A day that came back cut short is counted by a second, aggregate query, so its true size is said. */
const readDay = async (read: AnalyticsQueryRead, day: string): Promise<AnalyticsWindowRead> => {
  const listed = await readRaw(read, analyticsDayQuery(day));
  if (!listed.truncated) return { rows: listed.results, partial: [] };
  const counted = await read(`sum by (day) ${analyticsDayQuery(day)}`);
  const total = counted.kind === 'aggregate' ? counted.results[0] : undefined;
  const cost = total?.equivalentApiCostUsdMicros;
  const unpriced = cost === undefined ? 0 : cost.total - cost.known;
  return { rows: listed.results, partial: [{ day, sessions: total?.sessions ?? listed.results.length, unpriced }] };
};

export const readAnalyticsWindow = async (
  read: AnalyticsQueryRead,
  days: readonly string[],
): Promise<AnalyticsWindowRead> => {
  const parts = await Promise.all(
    analyticsMonthGlobs(days).map(async (glob): Promise<readonly AnalyticsWindowRead[]> => {
      const month = await readRaw(read, analyticsDayQuery(glob));
      if (!month.truncated) return [{ rows: month.results, partial: [] }];
      const prefix = glob.slice(0, -1);
      return await Promise.all(days.filter(day => day.startsWith(prefix)).map(day => readDay(read, day)));
    }),
  );
  const reads = parts.flat();
  return { rows: reads.flatMap(part => part.rows), partial: reads.flatMap(part => part.partial) };
};

export const readMachineWindow = async (
  read: AnalyticsQueryRead,
  days: readonly string[],
  machine: OverviewMachine,
): Promise<MachineWindowRead> => {
  const window = await readAnalyticsWindow(read, days);
  return {
    rows: window.rows.map(row => overviewRow(row, machine)),
    partial: window.partial.map(day => ({ ...day, daemonId: machine.daemonId })),
  };
};
