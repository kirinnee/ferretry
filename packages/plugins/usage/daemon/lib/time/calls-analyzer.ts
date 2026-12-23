import { type FerretId, type FerretSummary, transcriptSourceIdentity } from '@ferretry/core-ferrets/contract';
import { ApiError } from '@ferretry/kernel/contract';
import type { CallMeterApi } from '@ferretry/plugin-terminals/contract';
import type { TimeCalls } from '../../../contract/index.ts';
import { CONTEXT_LIMITS } from '../context/analyzer.ts';
import type { TimeAnalyzer } from './analyzer.ts';
import { commandTree } from './calls-tree.ts';
import { callsTotal, copyRuns, heaviestRows, type Readings, slowestRows, toolRows } from './calls.ts';
import { finishedTime } from './fold.ts';

export const NO_METER =
  'This daemon has no call meter (it measures on Linux only), so CPU and memory are not measured here.';
const METER_FAILED = 'The call meter did not answer, so CPU and memory are not shown for now.';
export const NO_READINGS = 'No readings right now: the call meter has no numbers for this ferret yet.';

export interface TimeCallsDeps {
  readonly analyzer: Pick<TimeAnalyzer, 'gated' | 'advance'>;
  readonly get: (ferret: FerretId) => Promise<FerretSummary | undefined>;
  /** The meter, when this daemon has one. It does NOT check who asks: the route has checked the caller's reach before this runs. */
  readonly meter: () => CallMeterApi | undefined;
  readonly nowMs: () => number;
}

/**
 * The Calls view: Time's own fold (the same read Time and Pack join, one pass) and the call meter's rows, joined by
 * (ferret, transcript source identity, byte offset). The meter is asked only after the fold was read for a caller already admitted.
 */
export class TimeCallsAnalyzer {
  constructor(private readonly deps: TimeCallsDeps) {}

  async analyze(ferret: FerretId): Promise<TimeCalls> {
    const { analyzer, nowMs } = this.deps;
    return await analyzer.gated(async () => {
      const summary = await this.deps.get(ferret);
      if (summary === undefined) throw new ApiError(404, `no ferret ${ferret}`, 'not_found');
      const advanced = await analyzer.advance(ferret, {
        bytes: CONTEXT_LIMITS.readBytes,
        deadline: nowMs() + CONTEXT_LIMITS.elapsedMs,
      });
      const base = {
        v: 1 as const,
        ferret,
        computedAt: new Date(nowMs()).toISOString() as TimeCalls['computedAt'],
        status: advanced.status,
        ...(advanced.note === undefined ? {} : { note: advanced.note }),
        live: summary.state !== 'stopped' && advanced.status === 'read',
      };
      if (advanced.status === 'unreadable' || advanced.fold.startedAt === undefined)
        return {
          ...base,
          startedAt: null,
          slowest: [],
          heaviest: [],
          tools: [],
          toolsTotal: 0,
          tree: { groups: [], unmeasured: 0, leftOut: 0, noEnd: 0 },
          callsTotal: 0,
          waited: 0,
          meter: { state: 'off', why: NO_METER },
        };
      const fold = finishedTime(advanced.fold, undefined, false);
      // The runs are the fold's own while it waits for the meter: a run that ends meanwhile must not be counted without a reading.
      const runs = copyRuns(fold.runs);
      const started = fold.startedAt as number;
      const found = await this.#readings(ferret, transcriptSourceIdentity(fold.file), runs.long.length > 0);
      const tools = toolRows(runs, found.readings);
      return {
        ...base,
        startedAt: new Date(started).toISOString() as TimeCalls['startedAt'],
        slowest: slowestRows(runs, started, found.readings),
        heaviest: heaviestRows(runs, started, found.readings),
        tools: tools.rows,
        toolsTotal: tools.total,
        tree: commandTree(runs, found.readings),
        callsTotal: callsTotal(runs),
        waited: runs.waited,
        meter: found.meter,
      };
    });
  }

  async #readings(
    ferret: string,
    identity: string | undefined,
    shellRuns: boolean,
  ): Promise<{ readonly readings: Readings; readonly meter: TimeCalls['meter'] }> {
    return await readMeter(this.deps.meter(), ferret, identity, shellRuns);
  }
}

/** What the call meter says of ONE ferret's shell runs, and whether it answered. The Calls view and the pack's tree read it the same way. */
export async function readMeter(
  meter: CallMeterApi | undefined,
  ferret: string,
  identity: string | undefined,
  shellRuns: boolean,
): Promise<{ readonly readings: Readings; readonly meter: TimeCalls['meter'] }> {
  const off = (why: string) => ({ readings: undefined, meter: { state: 'off' as const, why } });
  if (meter === undefined) return off(NO_METER);
  // The meter keeps the tail's source identity (16 characters); the reader's file token (22) is the same digest, cut longer.
  if (identity === undefined) return off(METER_FAILED);
  try {
    const rows = await meter.rows(ferret, identity);
    // A meter that is down or timed out answers [] like one with nothing yet: with shell runs in the list that is "no readings".
    return rows.length === 0 && shellRuns
      ? off(NO_READINGS)
      : { readings: new Map(rows.map(row => [row.offset, row])), meter: { state: 'on' } };
  } catch (error) {
    if (error instanceof ApiError && error.code === 'plugin_unavailable') throw error;
    return off(METER_FAILED);
  }
}
