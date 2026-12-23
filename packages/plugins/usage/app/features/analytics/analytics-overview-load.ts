/**
 * READING ONE WINDOW OF SESSIONS with the fewest requests the query language allows.
 *
 * The overview needs per-session rows (see `analytics-overview.ts` for why an aggregate cannot carry a
 * partial cost), and a raw read returns at most one page of the newest rows. So the read starts wide
 * and narrows only where it has to:
 *
 * 1. one raw read per calendar month the window touches — a small fleet is done here, in one or two
 *    requests;
 * 2. a month that came back truncated is re-read one day at a time, for the window's days only;
 * 3. a single day that is still truncated keeps the rows it listed, and its session and unpriced
 *    counts come from the daemon's own `sum by (day)` for that day, so the totals stay true and the
 *    day is marked partial rather than silently short.
 *
 * Nothing here knows a daemon or a transport: the caller hands in a function that answers one query.
 */

import type { AnalyticsRawSession, AnalyticsResponse, AnalyticsRunning } from '../../../contract/index.ts';
import { normalizeAnalyticsResponse } from '../../../contract/analytics-token-schema.ts';

import {
  type AnalyticsPartialDay,
  analyticsMonthGlobs,
  type OverviewMachine,
  type OverviewRow,
  overviewRow,
} from './analytics-overview.ts';

export type AnalyticsQueryRead = (query: string) => Promise<AnalyticsResponse>;

export interface AnalyticsWindowRead {
  readonly rows: readonly AnalyticsRawSession[];
  readonly partial: readonly AnalyticsPartialDay[];
  /**
   * How much of the running ferrets the answers could state, when the daemon was asked for them and knew how to answer. Every
   * answer of one machine carries the same counts (they ignore the query), so the first is taken, never a sum.
   */
  readonly running?: AnalyticsRunning;
  /**
   * How many of the sessions of the window are still counted the OLD way (their figures are in every total, too high for Claude). Absent
   * when the daemon does not say ("not reported", never 0).
   */
  readonly countedOldWay?: number;
  /** The same for sessions that keep their stored price because their conversation cannot be read (`scope.keepsOldPrice`). */
  readonly keepsOldPrice?: number;
  /** The same for sessions whose figures are a floor ("at least": part of them is not known) (`scope.atLeast`). */
  readonly atLeast?: number;
  /**
   * Whether the list of running ferrets is whole, when the page asked for them: it reads `{state="running"}` once more because a busy
   * day lists only its newest 100 rows and so loses a ferret that started early and still runs. `false`: that answer was cut off or
   * failed, so a running ferret that is in no bar is not known to be one from before the period. Absent: not asked.
   */
  readonly runningListed?: boolean;
}

/** A raw matcher on the `day` label; `value` may be a month glob or one exact day. */
export const analyticsDayQuery = (value: string): string => `{day=${JSON.stringify(value)}}`;

type RawResponse = Extract<AnalyticsResponse, { readonly kind: 'raw' }>;

const readRaw = async (read: AnalyticsQueryRead, query: string): Promise<RawResponse> => {
  const response = await read(query);
  if (response.kind !== 'raw') throw new Error(`expected session rows for ${query}`);
  return normalizeAnalyticsResponse(response);
};

const readDay = async (read: AnalyticsQueryRead, day: string): Promise<AnalyticsWindowRead> => {
  const listed = await readRaw(read, analyticsDayQuery(day));
  // A day's own count is exact whether or not its rows were all listed.
  const { countedOldWay, keepsOldPrice, atLeast } = listed.scope;
  const oldWay = {
    ...(countedOldWay === undefined ? {} : { countedOldWay }),
    ...(keepsOldPrice === undefined ? {} : { keepsOldPrice }),
    ...(atLeast === undefined ? {} : { atLeast }),
  };
  if (!listed.truncated) return { rows: listed.results, partial: [], ...oldWay };
  const counted = await read(`sum by (day) ${analyticsDayQuery(day)}`);
  const total = counted.kind === 'aggregate' ? counted.results[0] : undefined;
  const cost = total?.equivalentApiCostUsdMicros;
  return {
    rows: listed.results,
    ...oldWay,
    partial: [
      {
        day,
        sessions: total?.sessions ?? listed.results.length,
        unpriced: cost === undefined ? 0 : cost.total - cost.known,
      },
    ],
  };
};

/** Reads every session that started on one of `days`, narrowing a month to days only when it must. */
export const readAnalyticsWindow = async (
  asked: AnalyticsQueryRead,
  days: readonly string[],
): Promise<AnalyticsWindowRead> => {
  let running: AnalyticsRunning | undefined;
  const read: AnalyticsQueryRead = async query => {
    const response = await asked(query);
    running ??= response.running;
    return response;
  };
  const parts = await Promise.all(
    analyticsMonthGlobs(days).map(async (glob): Promise<readonly AnalyticsWindowRead[]> => {
      const month = await readRaw(read, analyticsDayQuery(glob));
      if (!month.truncated) {
        // The month's own count covers the whole month; the window may be a part of it, so the flagged rows of the window are counted.
        const inWindow = (flag: 'countedOldWay' | 'keepsOldPrice' | 'atLeast'): number =>
          month.results.filter(row => row[flag] === true && days.includes(row.day ?? '')).length;
        return [
          {
            rows: month.results,
            partial: [],
            ...(month.scope.countedOldWay === undefined ? {} : { countedOldWay: inWindow('countedOldWay') }),
            ...(month.scope.keepsOldPrice === undefined ? {} : { keepsOldPrice: inWindow('keepsOldPrice') }),
            ...(month.scope.atLeast === undefined ? {} : { atLeast: inWindow('atLeast') }),
          },
        ];
      }
      const prefix = glob.slice(0, -1);
      return await Promise.all(days.filter(day => day.startsWith(prefix)).map(day => readDay(read, day)));
    }),
  );
  const reads = parts.flat();
  const rows = reads.flatMap(part => part.rows);
  let runningListed: boolean | undefined;
  if (running !== undefined && running.running > 0) {
    // One request more, never lost behind a busy day's page: the running ferrets of the machine, joined to the rows by id.
    try {
      const live = await readRaw(read, '{state="running"}');
      const have = new Set(rows.map(row => row.id));
      for (const row of live.results) if (!have.has(row.id)) rows.push(row);
      runningListed = !live.truncated;
    } catch {
      runningListed = false;
    }
  }
  const said = reads.filter(part => part.countedOldWay !== undefined);
  const kept = reads.filter(part => part.keepsOldPrice !== undefined);
  const floors = reads.filter(part => part.atLeast !== undefined);
  return {
    rows,
    partial: reads.flatMap(part => part.partial),
    ...(running === undefined ? {} : { running }),
    ...(runningListed === undefined ? {} : { runningListed }),
    ...(said.length === 0 ? {} : { countedOldWay: said.reduce((sum, part) => sum + (part.countedOldWay ?? 0), 0) }),
    ...(kept.length === 0 ? {} : { keepsOldPrice: kept.reduce((sum, part) => sum + (part.keepsOldPrice ?? 0), 0) }),
    ...(floors.length === 0 ? {} : { atLeast: floors.reduce((sum, part) => sum + (part.atLeast ?? 0), 0) }),
  };
};

export interface MachineWindowRead {
  readonly rows: readonly OverviewRow[];
  readonly partial: readonly AnalyticsPartialDay[];
  /** What this machine said of its running ferrets; absent when it was not asked or does not know the question. */
  readonly running?: AnalyticsRunning;
  /** How many sessions of the window this machine still counts the old way; absent when it does not say. */
  readonly countedOldWay?: number;
  /** How many sessions of the window keep their stored price; absent when it does not say. */
  readonly keepsOldPrice?: number;
  /** How many sessions of the window hold figures that are a floor; absent when it does not say. */
  readonly atLeast?: number;
  /** Whether the list of this machine's running ferrets is whole (see `AnalyticsWindowRead`); absent when not asked. */
  readonly runningListed?: boolean;
}

/** One machine's window, every row and partial day tagged with the machine it came from. */
export const readMachineWindow = async (
  read: AnalyticsQueryRead,
  days: readonly string[],
  machine: OverviewMachine,
): Promise<MachineWindowRead> => {
  const window = await readAnalyticsWindow(read, days);
  return {
    rows: window.rows.map(row => overviewRow(row, machine)),
    partial: window.partial.map(day => ({ ...day, daemonId: machine.daemonId })),
    ...(window.running === undefined ? {} : { running: window.running }),
    ...(window.runningListed === undefined ? {} : { runningListed: window.runningListed }),
    ...(window.countedOldWay === undefined ? {} : { countedOldWay: window.countedOldWay }),
    ...(window.keepsOldPrice === undefined ? {} : { keepsOldPrice: window.keepsOldPrice }),
    ...(window.atLeast === undefined ? {} : { atLeast: window.atLeast }),
  };
};
