import { AskIdSchema, type AskRef, RaiseKeySchema } from '../../../contract/v2/index.ts';
import type { AsksService } from '../service.ts';

/** Rules choose no item themselves. This port only reads, settles and removes duplicate quiet notices. */
export interface RuleAgenda {
  isOwnOpen(ferret: string, item: string): Promise<boolean>;
  close(ferret: string, item: string): Promise<void>;
  clearNotices(ferret: string, rules: readonly string[]): Promise<void>;
}

/** The same asks store owns the item and its notices, even with the Agenda plugin off. */
export class RulesAgenda implements RuleAgenda {
  constructor(private readonly asks: Pick<AsksService, 'show' | 'find' | 'closeIfRevision'>) {}

  async isOwnOpen(ferret: string, item: string): Promise<boolean> {
    const row = await this.asks.show(AskIdSchema.parse(item));
    return row?.state === 'open' && row.raisedBy === 'agent' && row.raiser === ferret && row.from === ferret;
  }

  async close(ferret: string, item: string): Promise<void> {
    const ref = AskIdSchema.parse(item);
    const row = await this.asks.show(ref);
    if (row?.state !== 'open' || row.raisedBy !== 'agent' || row.raiser !== ferret || row.from !== ferret) return;
    // The rules were decided by the owner. This records their outcome without a second answer or delivery.
    const closed = await this.asks.closeIfRevision(
      'asks',
      ref,
      row.version,
      { reason: 'approved' },
      {
        by: 'host',
        requestId: `rules-settled:${ferret}:${item}:${String(row.version)}`,
      },
    );
    if (!closed.consumed) throw new Error('the item changed while its rules were being settled');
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
            requestId: `rules-shown:${ferret}:${row.id}:${String(full.version)}`,
          },
        );
      }
      cursor = page.next ?? undefined;
    } while (cursor !== undefined);
  }
}
