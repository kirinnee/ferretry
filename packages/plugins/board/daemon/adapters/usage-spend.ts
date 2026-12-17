/**
 * What was spent today, read from Usage (Work wiring E5). One query per scope that has a spend limit; a scope with no limit
 * is never read, so a machine that limits nothing asks Usage nothing.
 *
 * "Today" is the calendar day in the machine's own time zone (`zone`), as the owner reads it: the query names the day as a
 * date range, which Usage reads in that zone. A project's spend is the cost of the sessions that ran in its folder
 * (its registered path, or a folder below it such as a worktree); the machine's is every session's. The cost is Usage's
 * equivalent API cost (not a bill), kept in whole USD MICROS from Usage's own integer figure to the scheduler: no float is summed.
 * A cost Usage could not price is left out (it stays unknown, never a guess).
 *
 * WHY the folder is matched here and not in the query: Usage's only way to say "under a folder" is a glob, and a glob of
 * `<folder>*` also matches a sibling that shares the prefix (`/work/p` and `/work/project2`), while a folder that itself holds a
 * `*` or `?` would widen it again. So the query only NARROWS (the glob is always a superset of the folder and what is below
 * it) and groups by `cwd`; the sessions that count are then picked here: `cwd` is the folder, or is under `folder + '/'`.
 */
import type { AnalyticsAggregateResult, UsageApi } from '@ferretry/plugin-usage/contract';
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

/** The cost of one aggregate row in whole micros: its priced total, else what the priced sessions add up to. */
const costOf = (row: AnalyticsAggregateResult): number => {
  const cost = row.equivalentApiCostUsdMicros;
  return Math.round(cost.value ?? cost.knownSum ?? 0);
};

/** Whether a session's folder is the project's folder or lies under it (never a sibling that merely shares the prefix). */
export const isUnder = (cwd: string, folder: string): boolean => {
  const root = folder.length > 1 && folder.endsWith('/') ? folder.slice(0, -1) : folder;
  return cwd === root || cwd.startsWith(root === '/' ? '/' : `${root}/`);
};

export class UsageSpend {
  constructor(private readonly ports: UsageSpendPorts) {}

  async spent(scopes: SpendScopes): Promise<SpentToday> {
    const day = dayIn(this.ports.zone, this.ports.nowMs());
    const range = `[${day}..${day}]`;
    const read = async (selector: string, grouped: boolean): Promise<readonly AnalyticsAggregateResult[]> => {
      const answer = await this.ports.usage.insights({
        query: `sum(cost_usd)${grouped ? ' by (cwd)' : ''} ${selector} ${range}`,
        timeZone: this.ports.zone,
      });
      return answer.kind === 'aggregate' ? answer.results : [];
    };
    const byProjectMicros = new Map<string, number>();
    for (const project of scopes.projects) {
      const folder = await this.ports.folderOf(project);
      // A project with no folder has no sessions to count: it has spent nothing Usage can see.
      const rows = folder === undefined ? [] : await read(`{cwd=${JSON.stringify(`${folder}*`)}}`, true);
      byProjectMicros.set(
        project,
        rows
          .filter(row => folder !== undefined && isUnder(row.labels['cwd'] ?? '', folder))
          .reduce((total, row) => total + costOf(row), 0),
      );
    }
    const everything = scopes.machine ? await read('', false) : undefined;
    return {
      machineMicros: everything === undefined ? undefined : everything[0] === undefined ? 0 : costOf(everything[0]),
      byProjectMicros,
    };
  }
}
