import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { CallMeterApi } from '@ferretry/plugin-terminals/contract';
import { ApiError } from '@ferretry/kernel/contract';
import type { TimeCalls } from '../../../contract/index.ts';
import { CONTEXT_LIMITS } from '../context/analyzer.ts';
import type { TimeAnalyzer } from './analyzer.ts';
import { callsTotal, heaviestRows, type Reading, slowestRows, toolRows } from './calls.ts';
import { finishedTime } from './fold.ts';

const NO_METER = 'This daemon has no call meter (it measures on Linux only), so CPU and memory are not measured here.';
const METER_FAILED = 'The call meter did not answer, so CPU and memory are not shown for now.';

export interface TimeCallsDeps {
  readonly analyzer: Pick<TimeAnalyzer, 'gated' | 'advance'>;
  /** The meter, when this daemon has one. It does NOT check who asks: the route has checked the caller's reach before this runs. */
  readonly meter: () => CallMeterApi | undefined;
  readonly nowMs: () => number;
}

/**
 * The Calls view: Time's own fold (the same read Time and Pack join, one pass) and the call meter's rows, joined by
 * (ferret, transcript file, byte offset). The meter is asked only after the fold was read for a caller already admitted.
 */
export class TimeCallsAnalyzer {
  constructor(private readonly deps: TimeCallsDeps) {}

  async analyze(ferret: FerretId): Promise<TimeCalls> {
    const { analyzer, nowMs } = this.deps;
    return await analyzer.gated(async () => {
      const advanced = await analyzer.advance(ferret, {
        bytes: CONTEXT_LIMITS.readBytes,
        deadline: nowMs() + CONTEXT_LIMITS.elapsedMs,
      });
      const computedAt = new Date(nowMs()).toISOString() as TimeCalls['computedAt'];
      const meter = { state: 'off' as const, why: NO_METER };
      if (advanced.status === 'unreadable' || advanced.fold.startedAt === undefined)
        return empty(ferret, computedAt, advanced.status, advanced.note, meter);
      const fold = finishedTime(advanced.fold, undefined, false);
      const started = fold.startedAt as number;
      const found = await this.#readings(ferret, fold.file);
      const tools = toolRows(fold.runs, found.readings);
      return {
        v: 1,
        ferret,
        computedAt,
        status: advanced.status,
        ...(advanced.note === undefined ? {} : { note: advanced.note }),
        startedAt: new Date(started).toISOString() as TimeCalls['startedAt'],
        slowest: slowestRows(fold.runs, started, found.readings),
        heaviest: heaviestRows(fold.runs, started, found.readings),
        tools: tools.rows,
        toolsTotal: tools.total,
        callsTotal: callsTotal(fold.runs),
        meter: found.meter,
      };
    });
  }

  async #readings(
    ferret: string,
    file: string,
  ): Promise<{ readonly readings: ReadonlyMap<number, Reading> | undefined; readonly meter: TimeCalls['meter'] }> {
    const meter = this.deps.meter();
    if (meter === undefined) return { readings: undefined, meter: { state: 'off', why: NO_METER } };
    try {
      const rows = await meter.rows(ferret, file);
      return { readings: new Map(rows.map(row => [row.offset, row])), meter: { state: 'on' } };
    } catch (error) {
      if (error instanceof ApiError && error.code === 'plugin_unavailable') throw error;
      return { readings: undefined, meter: { state: 'off', why: METER_FAILED } };
    }
  }
}

const empty = (
  ferret: FerretId,
  computedAt: TimeCalls['computedAt'],
  status: TimeCalls['status'],
  note: string | undefined,
  meter: TimeCalls['meter'],
): TimeCalls => ({
  v: 1,
  ferret,
  computedAt,
  status,
  ...(note === undefined ? {} : { note }),
  startedAt: null,
  slowest: [],
  heaviest: [],
  tools: [],
  toolsTotal: 0,
  callsTotal: 0,
  meter,
});
