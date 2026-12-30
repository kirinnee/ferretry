import type { AsksApiV2, AskId, AskRow } from '@ferretry/core-asks/contract/v2';
import type { FerretId } from '@ferretry/kernel/contract';
import type { AgendaClearAgentsResult } from '../../contract/index.ts';
import { readRows } from './find-pages.ts';
import { isCardAsk } from './card-ask.ts';

/** The note each dismissal carries, so the ferret and the audit say who cleared it and why. */
const CLEARED_NOTE = 'cleared by the owner (agenda clear --agents)';

/** The same for one ferret that a person stops. */
const STOPPED_NOTE = 'not needed any more: the owner stopped its ferret';

/** Which ferrets on this machine are agent ferrets: the ones the agenda's "Agents" filter lists. */
export interface AgentFerretDirectory {
  agentFerrets(): Promise<readonly FerretId[]>;
}

/**
 * A task's ask is the owner's question about a task, not a ferret's backlog: clearing never touches one.
 * A topic is no item: it is never closed, so it is not counted either.
 */
const isBacklog = (row: AskRow): boolean => row.type !== 'topic' && !isCardAsk(row);

/**
 * THE OWNER'S "CLEAR ALL FROM AGENT FERRETS" (docs/agenda.md § Clearing the agent ferrets' backlog): every open ask about
 * every non-interactive ferret on this machine is DISMISSED, as the owner. An interactive ferret's asks are never read.
 * Each ask goes through the owner's own dismissal (`close` as `dismissed`, by the Agenda transport acting as `host`; `ownerAction` is for the machine's own asks only) with a request id made from the ask (`agenda.clear:<id>`), so a clear
 * that is repeated or retried dismisses each ask once; an ask that cannot be closed is skipped and not counted.
 *
 * A question that is asked with another ferret's open one is not open, and goes all the same: else the answer there would start a ferret whose items are gone.
 */
export class AgendaAgentClearer {
  constructor(
    private readonly agents: AgentFerretDirectory,
    private readonly asks: Pick<AsksApiV2, 'find' | 'close' | 'standingItems' | 'endStanding'>,
  ) {}

  /** What a clear would dismiss now; changes nothing. */
  async preview(): Promise<AgendaClearAgentsResult> {
    let cleared = 0;
    let ferrets = 0;
    for (const ferret of await this.agents.agentFerrets()) {
      const found = (await this.openIds(ferret)).length + (await this.standing(ferret).catch(() => [])).length;
      cleared += found;
      if (found > 0) ferrets += 1;
    }
    return { cleared, ferrets };
  }

  /** Dismisses every open ask about the agent ferrets. */
  async clear(by: string = 'host'): Promise<AgendaClearAgentsResult> {
    let cleared = 0;
    let ferrets = 0;
    for (const ferret of await this.agents.agentFerrets()) {
      let here = 0;
      for (const id of await this.openIds(ferret)) {
        const closed = await this.asks
          .close(id, { reason: 'dismissed', note: CLEARED_NOTE }, { requestId: `agenda.clear:${id}` as never, by })
          .then(
            () => true,
            () => false,
          );
        if (closed) here += 1;
      }
      for (const id of await this.standing(ferret).catch(() => []))
        if (await this.asks.endStanding?.(id).catch(() => false)) here += 1;
      cleared += here;
      if (here > 0) ferrets += 1;
    }
    return { cleared, ferrets };
  }

  /**
   * ONE FERRET a person stops (`stop-ferret.tsx`), whatever its mode: the open items its Agenda list shows, so never a Request. They are only
   * closed: nothing in them is answered, a question that would give a right included. Every one is tried. One that is then still open is an error
   * here, not a smaller number: the person is told that items are still open.
   */
  async ofFerret(
    ferret: FerretId,
    options: { readonly dryRun: boolean; readonly by: string },
  ): Promise<AgendaClearAgentsResult> {
    const read = async (): Promise<readonly AskId[]> =>
      (await readRows(this.asks, { in: `ferret:${ferret}`, state: ['open'], requests: 'none' }, 2)).rows
        .filter(isBacklog)
        .map(row => row.id);
    const open = await read();
    const standing = await this.standing(ferret);
    const cleared = open.length + standing.length;
    let refused: unknown;
    if (!options.dryRun)
      for (const id of open)
        await this.asks
          .close(
            id,
            { reason: 'dismissed', note: STOPPED_NOTE, withItsFerret: true },
            { requestId: `agenda.stopped:${id}` as never, by: options.by },
          )
          .catch((reason: unknown) => {
            refused = reason;
          });
    // A failure here is thrown: one that still stands would start the ferret again.
    if (!options.dryRun) for (const id of standing) await this.asks.endStanding?.(id);
    // One that somebody closed in the same moment refuses the second closing, and is closed all the same.
    if (refused !== undefined && (await read()).some(id => open.includes(id))) throw refused;
    return { cleared, ferrets: cleared > 0 ? 1 : 0 };
  }

  /** Its questions that are asked with another ferret's open one; none on a build without them. */
  private async standing(ferret: FerretId): Promise<readonly AskId[]> {
    return (await this.asks.standingItems?.(ferret)) ?? [];
  }

  private async openIds(ferret: FerretId): Promise<readonly AskId[]> {
    const found = await readRows(this.asks, { in: `ferret:${ferret}`, state: ['open'] }, 2).catch(() => undefined);
    return (found?.rows ?? []).filter(isBacklog).map(row => row.id);
  }
}
