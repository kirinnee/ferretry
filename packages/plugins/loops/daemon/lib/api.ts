/**
 * `LoopsApi`, the port other plugins and the app read (PLAN §5): rows, a loop's runs and the one write a run's ferret may make.
 * Reads are one indexed page each. `report` is the GUARDED MINIMUM — the run must exist, be `running`, belong to the calling
 * ferret and have no outcome yet — and L3 owns the rest (card notes, asks, stop rules) behind it.
 */
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { err, ok } from '@ferretry/std';
import {
  type LoopsApi,
  type LoopsRefusal,
  MAX_RUN_REPORT_BYTES,
  type Page,
  parseRunId,
  type RunRow,
} from '../../contract/index.ts';
import { runRow } from './rows.ts';
import type { LoopsService } from './service.ts';
import type { LoopsStore } from './store.ts';

const MAX_PAGE = 100;
const DEFAULT_PAGE = 25;

/** A page size is a whole number in [1, MAX_PAGE]: SQLite reads `LIMIT -1` as no limit at all, so nothing else reaches the store. */
export const pageLimit = (requested: number | undefined): number =>
  requested === undefined || !Number.isFinite(requested)
    ? DEFAULT_PAGE
    : Math.min(Math.max(Math.trunc(requested), 1), MAX_PAGE);
const refuse = (code: LoopsRefusal['code'], message: string) => err<LoopsRefusal>({ code, message });

export const createLoopsApi = (
  service: Pick<LoopsService, 'list' | 'show'>,
  store: LoopsStore,
  nowMs: () => number,
  judged?: (task: string, head: string) => Promise<boolean>,
  hasRunFor?: (task: string, version: number) => Promise<'yes' | 'no' | 'unknown'>,
): LoopsApi => ({
  ...(judged === undefined ? {} : { judgePassed: judged }),
  ...(hasRunFor === undefined ? {} : { hasRunFor }),
  list: async options => await service.list({ limit: pageLimit(options.limit), cursor: options.cursor }),
  show: async id => await service.show(id),
  runs: async (id, options): Promise<Page<RunRow>> => {
    const before = options.cursor === undefined ? Number.MAX_SAFE_INTEGER : Number(options.cursor);
    const limit = pageLimit(options.limit);
    const stored = await store.runsOf(id, Number.isSafeInteger(before) ? before : Number.MAX_SAFE_INTEGER, limit);
    const last = stored.at(-1);
    return {
      rows: stored.map(({ seq: _seq, ...run }) => runRow(run)),
      nextCursor: stored.length < limit || last === undefined ? null : String(last.seq),
    };
  },
  report: async (by: FerretId, runId, outcome, text) => {
    if (new TextEncoder().encode(text).length > MAX_RUN_REPORT_BYTES)
      return refuse('invalid', `a report is at most ${String(MAX_RUN_REPORT_BYTES)} bytes`);
    if (!parseRunId(runId).ok) return refuse('invalid', `${runId} is not a run`);
    const run = await store.run(runId);
    if (run === undefined) return refuse('not-found', `no run ${runId}`);
    if (run.ferret !== by || run.state !== 'running' || run.outcome !== null)
      return refuse('forbidden', `${runId} takes one report, from its own ferret, while it runs`);
    if (!(await store.report(runId, by, outcome, text, nowMs())))
      return refuse('forbidden', `${runId} was reported already`);
    const done = await store.run(runId);
    return done === undefined ? refuse('not-found', `no run ${runId}`) : ok(runRow(done));
  },
});
