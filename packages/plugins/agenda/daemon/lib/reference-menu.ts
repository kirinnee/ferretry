import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { ASK_REFERENCE_SIGIL } from '@ferretry/core-asks/contract/v2';
import {
  type ReferenceCatalogEntry,
  type ReferenceCatalogInput,
  type ReferenceCatalogProvider,
  referenceCatalogLimit,
} from '@ferretry/plugin-conversation/contract';

/** The longest `label` a catalog entry may carry (the contract's bound); a longer subject is cut, never refused. */
const LABEL_MAX = 256;

const clip = (text: string): string => (text.length <= LABEL_MAX ? text : `${text.slice(0, LABEL_MAX - 1)}…`);

/**
 * THE `!` MENU OF A FERRET'S COMPOSER (reference.catalog, lead decision Q6): the ferret's open asks. The token is the
 * ask's machine id (`A3`), the label its title, the detail its kind. A query narrows by id, title or kind, case ignored.
 * One page of rows (`find`), never the whole history. Only ids, titles and kinds leave: no token, no digest.
 */
export class AgendaReferenceMenu implements ReferenceCatalogProvider {
  constructor(private readonly asks: Pick<AsksApiV2, 'find'>) {}

  async entries(input: ReferenceCatalogInput): Promise<readonly ReferenceCatalogEntry[]> {
    const wanted = input.query?.trim().toLowerCase() ?? '';
    const limit = referenceCatalogLimit(ASK_REFERENCE_SIGIL);
    const page = await this.asks.find({
      in: `ferret:${input.ferret}`,
      state: ['open'],
      ...(wanted === '' ? { limit: Math.min(limit, 200) } : { limit: 200 }),
    });
    return page.rows
      .filter(row => wanted === '' || `${row.id} ${row.title} ${row.type}`.toLowerCase().includes(wanted))
      .slice(0, limit)
      .map(row => ({ token: row.id, label: clip(row.title), detail: row.type }));
  }
}
