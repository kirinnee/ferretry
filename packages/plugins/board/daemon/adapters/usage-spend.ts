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
 * HOW the folder is matched: Usage's only way to say "under a folder" is a glob, and `<folder>*` also matches a sibling that
 * shares the prefix (`/work/p` and `/work/project2`). So a folder is asked as two ungrouped sums, `{cwd=="<folder>"}` (a
 * literal match) and `{cwd="<folder>/*"}`. Never grouped: Usage refuses an answer of over 100 groups and every ferret works in
 * its own worktree. Each scope (the machine, each project) is read on its own and fails on its own (`unread`), so one
 * refused read never loses the others. A folder whose own name holds `*` or `?` is the one declared exception (see
 * `inFolder`).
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

/** The cost of an ungrouped answer: its one row, or nothing when no session matched. */
const costOfAll = (rows: readonly AnalyticsAggregateResult[]): number => (rows[0] === undefined ? 0 : costOf(rows[0]));

/** Whether a session's folder is the project's folder or lies under it (never a sibling that merely shares the prefix). */
export const isUnder = (cwd: string, folder: string): boolean => {
  const root = folder.length > 1 && folder.endsWith('/') ? folder.slice(0, -1) : folder;
  return cwd === root || cwd.startsWith(root === '/' ? '/' : `${root}/`);
};

export class UsageSpend {
  constructor(private readonly ports: UsageSpendPorts) {}

  /**
   * What was spent today in each scope asked for. EVERY scope is read on its own: one that cannot be read (Usage refused the
   * query, the folder lookup threw) is named in `unread` and left out of the figures, and the others are still answered, so a
   * busy project never costs the machine's limit its figure.
   */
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
    const total = async (selector: string): Promise<number> => costOfAll(await read(selector, false));
    const byProjectMicros = new Map<string, number>();
    const unreadProjects = new Set<string>();
    for (const project of scopes.projects) {
      try {
        const folder = await this.ports.folderOf(project);
        // A project with no folder has no sessions to count: it has spent nothing Usage can see.
        byProjectMicros.set(project, folder === undefined ? 0 : await this.inFolder(folder, total, read));
      } catch {
        unreadProjects.add(project);
      }
    }
    let machineMicros: number | undefined;
    let unreadMachine = false;
    if (scopes.machine) {
      try {
        machineMicros = await total('');
      } catch {
        unreadMachine = true;
      }
    }
    return { machineMicros, byProjectMicros, unread: { machine: unreadMachine, projects: unreadProjects } };
  }

  /**
   * One folder's spend: the folder itself (`==` is a literal match) plus what is below it (`<folder>/*`). Both are plain sums,
   * never grouped, because Usage refuses a grouped answer of more than 100 groups and every ferret works in its own worktree.
   * A folder whose own name holds `*` or `?` cannot be said as one glob (Usage's glob has no escape), so only that folder's
   * below-part is read grouped by `cwd` and picked here; it can still be refused when it holds over 100 folders, and that
   * costs this project's figure only.
   */
  private async inFolder(
    folder: string,
    total: (selector: string) => Promise<number>,
    read: (selector: string, grouped: boolean) => Promise<readonly AnalyticsAggregateResult[]>,
  ): Promise<number> {
    const root = folder.length > 1 && folder.endsWith('/') ? folder.slice(0, -1) : folder;
    const below = `${root === '/' ? '' : root}/*`;
    const self = await total(`{cwd==${JSON.stringify(root)}}`);
    if (!/[*?]/.test(root)) return self + (await total(`{cwd=${JSON.stringify(below)}}`));
    const rows = await read(`{cwd=${JSON.stringify(below)}}`, true);
    return rows.filter(row => isUnder(row.labels['cwd'] ?? '', root)).reduce((sum, row) => sum + costOf(row), self);
  }
}
