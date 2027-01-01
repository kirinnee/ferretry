import { AskIdSchema, type AskRef, type AgendaRead, RaiseKeySchema } from '../../../contract/v2/index.ts';
import type { AsksService } from '../service.ts';

/** Rules choose no item themselves. This port only reads, settles and removes duplicate quiet notices. */
export interface RuleAgenda {
  isOwnOpen(ferret: string, item: string): Promise<boolean>;
  close(ferret: string, item: string, reason: 'approved' | 'withdrawn'): Promise<void>;
  clearNotices(ferret: string, rules: readonly string[]): Promise<void>;
}

/** The same asks store owns the item and its notices, even with the Agenda plugin off. */
export class RulesAgenda implements RuleAgenda {
  constructor(
    private readonly asks: Pick<AsksService, 'show' | 'find' | 'closeIfRevision'>,
    private readonly readAgenda: (ref: AskRef) => Promise<AgendaRead | undefined>,
  ) {}

  async isOwnOpen(ferret: string, item: string): Promise<boolean> {
    return (await this.informational(ferret, AskIdSchema.parse(item))) !== undefined;
  }

  private async informational(ferret: string, ref: AskRef) {
    const row = await this.asks.show(ref);
    if (
      row?.state !== 'open' ||
      row.raisedBy !== 'agent' ||
      row.raiser !== ferret ||
      row.from !== ferret ||
      row.type !== 'agenda'
    )
      return undefined;
    const read = await this.readAgenda(ref);
    // A rule's yes must never answer a choice, a form, a task or a Request beside it. Words do not decide eligibility.
    if (
      read?.page?.type !== 'got-it' ||
      read.action.type !== 'got-it' ||
      read.request !== undefined ||
      read.answering === true ||
      read.hungMore === true ||
      read.hung?.some(act => act.state !== 'ended') === true ||
      read.requests?.some(request => request.state === 'open') === true
    )
      return undefined;
    return row;
  }

  async close(ferret: string, item: string, reason: 'approved' | 'withdrawn'): Promise<void> {
    const ref = AskIdSchema.parse(item);
    for (let attempt = 0; attempt < 2; attempt++) {
      const row = await this.informational(ferret, ref);
      // An item that now asks something else stays open; the rules service only clears its link.
      if (row === undefined) return;
      const closed = await this.asks.closeIfRevision(
        'asks',
        ref,
        row.version,
        { reason },
        {
          by: 'host',
          requestId: `rules-settled:${item}:${String(row.version)}`,
        },
      );
      if (closed.consumed) return;
    }
    throw new Error('the item changed twice while its rules were being settled');
  }

  async clearNotices(ferret: string, rules: readonly string[]): Promise<void> {
    const prefix = `rule-notice:${ferret}:`;
    let cursor: string | undefined;
    do {
      const page = await this.asks.find('asks', {
        state: ['open'],
        keyPrefix: RaiseKeySchema.parse(prefix),
        limit: 200,
        ...(cursor === undefined ? {} : { cursor }),
      });
      for (const row of page.rows) {
        const full = await this.asks.show(row.id);
        const key = full?.raiseKey?.slice(prefix.length).split(':');
        if (full === undefined || key === undefined || !rules.includes(key[1] ?? '') || key[0] === 'drop') continue;
        await this.asks.closeIfRevision(
          'asks',
          row.id as AskRef,
          full.version,
          { reason: 'superseded' },
          {
            requestId: `rules-shown:${row.id}:${String(full.version)}`,
          },
        );
      }
      cursor = page.next ?? undefined;
    } while (cursor !== undefined);
  }
}
