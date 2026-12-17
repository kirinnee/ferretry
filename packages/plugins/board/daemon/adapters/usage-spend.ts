/**
 * What was spent today, read from Usage (Work wiring E5). One query per scope that has a spend limit; a scope with no limit
 * is never read, so a machine that limits nothing asks Usage nothing.
 *
 * "Today" is the calendar day in the machine's own time zone (`zone`), as the owner reads it: the query names the day as a
 * date range, which Usage reads in that zone. A project's spend is the cost of the sessions that ran in its folder
 * (its registered path, or a folder below it such as a worktree); the machine's is every session's. The cost is Usage's
 * `cost_usd`: the equivalent API cost, not a bill. A cost Usage could not price is left out (it stays unknown, never a guess).
 */
import { type AnalyticsAggregateResult, type UsageApi, analyticsMetricValue } from '@ferretry/plugin-usage/contract';
import type { BoardProjectId } from '../../contract/index.ts';
import type { SpendScopes } from '../lib/work/planner.ts';
import type { SpentToday } from '../lib/work/to-scheduler.ts';

/** The day the clock says, as `YYYY-MM-DD` in `zone`. */
export const dayIn = (zone: string, nowMs: number): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    new Date(nowMs),
  );

export interface UsageSpendPorts {
  readonly usage: Pick<UsageApi, 'insights'>;
  /** A project's registered folder, or `undefined` for one with none (the Unfiled board). */
  readonly folderOf: (project: BoardProjectId) => Promise<string | undefined>;
  readonly nowMs: () => number;
  /** The IANA zone the owner's day is read in. */
  readonly zone: string;
}

const MICROS = 1e-6;

/** The cost of one aggregate row in USD: its priced total, else what the priced sessions add up to. */
const costOf = (row: AnalyticsAggregateResult | undefined): number => {
  if (row === undefined) return 0;
  return analyticsMetricValue(row, 'cost_usd') ?? (row.equivalentApiCostUsdMicros.knownSum ?? 0) * MICROS;
};

export class UsageSpend {
  constructor(private readonly ports: UsageSpendPorts) {}

  async spent(scopes: SpendScopes): Promise<SpentToday> {
    const day = dayIn(this.ports.zone, this.ports.nowMs());
    const range = `[${day}..${day}]`;
    const read = async (selector: string): Promise<number> => {
      const answer = await this.ports.usage.insights({
        query: `sum(cost_usd) ${selector} ${range}`,
        timeZone: this.ports.zone,
      });
      return answer.kind === 'aggregate' ? costOf(answer.results[0]) : 0;
    };
    const byProject = new Map<string, number>();
    for (const project of scopes.projects) {
      const folder = await this.ports.folderOf(project);
      // A project with no folder has no sessions to count: it has spent nothing Usage can see.
      byProject.set(project, folder === undefined ? 0 : await read(`{cwd=${JSON.stringify(`${folder}*`)}}`));
    }
    return { machine: scopes.machine ? await read('') : undefined, byProject };
  }
}
