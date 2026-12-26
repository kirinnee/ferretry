import type { AsksApiV2, AskId } from '@ferretry/core-asks/contract/v2';
import type { FerretId } from '@ferretry/kernel/contract';
import type { AgendaClearAgentsResult } from '../../contract/index.ts';
import { readRows } from './find-pages.ts';
import { isCardAsk } from './card-ask.ts';

/** The note each dismissal carries, so the ferret and the audit say who cleared it and why. */
const CLEARED_NOTE = 'cleared by the owner (agenda clear --agents)';

/** Which ferrets on this machine are agent ferrets: the ones the agenda's "Agents" filter lists. */
export interface AgentFerretDirectory {
  agentFerrets(): Promise<readonly FerretId[]>;
}

/**
 * THE OWNER'S "CLEAR ALL FROM AGENT FERRETS" (docs/agenda.md § Clearing the agent ferrets' backlog): every open ask about
 * every non-interactive ferret on this machine is DISMISSED, as the owner. An interactive ferret's asks are never read.
 * Each ask goes through the owner's own dismissal (`close` as `dismissed`, by the Agenda transport acting as `host`; `ownerAction` is for the machine's own asks only) with a request id made from the ask (`agenda.clear:<id>`), so a clear
 * that is repeated or retried dismisses each ask once; an ask that cannot be closed is skipped and not counted.
 */
export class AgendaAgentClearer {
  constructor(
    private readonly agents: AgentFerretDirectory,
    private readonly asks: Pick<AsksApiV2, 'find' | 'close'>,
  ) {}

  /** What a clear would dismiss now; changes nothing. */
  async preview(): Promise<AgendaClearAgentsResult> {
    let cleared = 0;
    let ferrets = 0;
    for (const ferret of await this.agents.agentFerrets()) {
      const open = await this.openIds(ferret);
      cleared += open.length;
      if (open.length > 0) ferrets += 1;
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
      cleared += here;
      if (here > 0) ferrets += 1;
    }
    return { cleared, ferrets };
  }

  private async openIds(ferret: FerretId): Promise<readonly AskId[]> {
    const found = await readRows(this.asks, { in: `ferret:${ferret}`, state: ['open'] }, 2).catch(() => undefined);
    // A task's ask is the owner's question about a task, not a ferret's backlog: clearing never touches one.
    // A topic is no item: it is never closed, so it is not counted either.
    return (found?.rows ?? []).filter(row => row.type !== 'topic' && !isCardAsk(row)).map(row => row.id);
  }
}
