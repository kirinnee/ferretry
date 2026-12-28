/**
 * What was spent today, read from Usage (Work wiring E5). One typed question per scope that has a spend limit
 * (`UsageApi.spentToday`); a scope with no limit is never asked, so a machine that limits nothing asks Usage nothing.
 *
 * Board writes no Usage query and knows nothing of how Usage matches a folder: it names the project's registered FOLDER and
 * the owner's zone, and Usage answers whole USD MICROS (equivalent API cost, not a bill) or `unknown` and why. Matching a
 * session to the folder, "today" in the zone and the bound on the work are Usage's (`contract/spend.ts`).
 *
 * UNKNOWN IS NEVER ZERO. A scope Usage could not answer, a project whose folder cannot be looked up (the Projects lookup is
 * absent or throws, or the project is not registered) and a Usage that is off are each named in `unread`, and the planner keeps
 * the last spend stall for it ("spend unknown"). Zero is reserved for the one scope that deliberately has no folder: the
 * Unfiled board, whose sessions Usage cannot attribute to a folder. Each scope is read on its own and fails on its own, so one
 * refused read never loses the others.
 *
 * AT LEAST IS NOT THE WHOLE. A cost known only as "at least" counts as the most it can be (Usage states it), and the ferrets nobody can
 * price are named in `doubt`: the planner starts nothing under a limit while there is one (`lib/work/day-limit.ts`).
 */
import type { SpentToday as UsageAnswer, UsageApi } from '@ferretry/plugin-usage/contract';
import { type BoardProjectId, UNFILED_PROJECT_ID } from '../../contract/index.ts';
import type { SpendScopes } from '../lib/work/planner.ts';
import type { SpendDoubt, SpentToday } from '../lib/work/to-scheduler.ts';

export interface UsageSpendPorts {
  readonly usage: Pick<UsageApi, 'spentToday'>;
  /** A project's registered folder; `undefined` when the lookup cannot say (it is unavailable or the project is unknown). */
  readonly folderOf: (project: BoardProjectId) => Promise<string | undefined>;
  /** The IANA zone the owner's day is read in. */
  readonly zone: string;
}

type Counted = Extract<UsageAnswer, { readonly micros: number }>;

const doubtOf = (answer: Counted): SpendDoubt | undefined =>
  answer.unpriced === 0 && answer.uncertain === undefined
    ? undefined
    : {
        noPrice: answer.unpriced,
        named: (answer.noPrice ?? []).map(({ session, model }) => ({
          ferret: session,
          ...(model === undefined ? {} : { model }),
        })),
        ...(answer.onlyPricesMissing === true ? { onlyPricesMissing: true as const } : {}),
        uncertain: answer.uncertain ?? 0,
      };

export class UsageSpend {
  constructor(private readonly ports: UsageSpendPorts) {}

  /** What was spent today in each scope asked for; a scope that cannot be read is in `unread` and absent from the figures. */
  async spent(scopes: SpendScopes): Promise<SpentToday> {
    const tz = this.ports.zone;
    const byProjectMicros = new Map<string, number>();
    const unreadProjects = new Set<string>();
    const doubts = new Map<string, SpendDoubt>();
    for (const project of scopes.projects) {
      try {
        if (project === UNFILED_PROJECT_ID) {
          byProjectMicros.set(project, 0);
          continue;
        }
        const folder = await this.ports.folderOf(project);
        const answer = folder === undefined ? undefined : await this.ports.usage.spentToday({ folders: [folder], tz });
        if (answer !== undefined && 'micros' in answer) {
          byProjectMicros.set(project, answer.highestMicros ?? answer.micros);
          const doubt = doubtOf(answer);
          if (doubt !== undefined) doubts.set(project, doubt);
        } else unreadProjects.add(project);
      } catch {
        unreadProjects.add(project);
      }
    }
    let machineMicros: number | undefined;
    let machineDoubt: SpendDoubt | undefined;
    let unreadMachine = false;
    if (scopes.machine) {
      try {
        const answer = await this.ports.usage.spentToday({ tz });
        if ('micros' in answer) {
          machineMicros = answer.highestMicros ?? answer.micros;
          machineDoubt = doubtOf(answer);
        } else unreadMachine = true;
      } catch {
        unreadMachine = true;
      }
    }
    return {
      machineMicros,
      byProjectMicros,
      unread: { machine: unreadMachine, projects: unreadProjects },
      ...(machineDoubt === undefined && doubts.size === 0
        ? {}
        : { doubt: { ...(machineDoubt === undefined ? {} : { machine: machineDoubt }), projects: doubts } }),
    };
  }
}
