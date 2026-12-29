import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { TOPIC_REFERENCE_SIGIL } from '@ferretry/core-asks/contract/v2';
import {
  type ReferenceCatalogEntry,
  type ReferenceCatalogInput,
  type ReferenceCatalogProvider,
  referenceCatalogLimit,
} from '@ferretry/plugin-conversation/contract';

/** The longest `label` a catalog entry may carry (the contract's bound); a longer title is cut, never refused. */
const LABEL_MAX = 256;

const clip = (text: string): string => (text.length <= LABEL_MAX ? text : `${text.slice(0, LABEL_MAX - 1)}…`);

/**
 * THE `#` MENU OF A FERRET'S COMPOSER (reference.catalog): the machine's topics. A topic is kept among the asks under an ask's number, so the
 * token is that id (`A12`) and the composer writes it as `#T12`; the label is the topic's title and the detail its state (`open` or `archived`).
 * An archived topic is `closed`: known, so `#T12` still proves and links, but not offered until its number is typed exactly.
 *
 * A query narrows by the topic's number (`t12` or `A12`) or a word of its title, case ignored. One page of rows (`find`), never the whole
 * history; a Request an older build made beside a topic is no topic of the owner's (`requests: 'none'`). Only ids, titles and states leave.
 */
export class AgendaTopicMenu implements ReferenceCatalogProvider {
  constructor(private readonly asks: Pick<AsksApiV2, 'find'>) {}

  async entries(input: ReferenceCatalogInput): Promise<readonly ReferenceCatalogEntry[]> {
    const wanted = input.query?.trim().toLowerCase() ?? '';
    const page = await this.asks.find({
      type: ['topic'],
      requests: 'none',
      state: ['open', 'archived'],
      limit: 200,
    });
    return page.rows
      .filter(
        row =>
          wanted === '' ||
          `${row.id} ${TOPIC_REFERENCE_SIGIL}t${row.id.slice(1)} ${row.title}`.toLowerCase().includes(wanted),
      )
      .slice(0, referenceCatalogLimit(TOPIC_REFERENCE_SIGIL))
      .map(row => ({
        token: row.id,
        label: clip(row.title),
        detail: row.state,
        ...(row.state === 'archived' ? { closed: true } : {}),
      }));
  }
}
