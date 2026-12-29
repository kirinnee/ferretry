import { cap } from '@ferretry/core-gate/contract';
import {
  type ReferenceCatalogEntry,
  type ReferenceCatalogInput,
  type ReferenceCatalogProvider,
  referenceCatalogLimit,
} from '@ferretry/plugin-conversation/contract';
import type { LoopRow, LoopsApi } from '../../contract/index.ts';

/** The most a loops page holds (the API's own bound): a longer list is read page by page. */
const PAGE = 100;
/** With a word typed, the most pages read looking for it: 5000 loops. */
const MAX_PAGES = 50;
/** The catalog's own bound for the printed label; a longer name is cut, never refused. */
const MAX_LABEL = 256;

const entryOf = (loop: LoopRow): ReferenceCatalogEntry => ({
  token: loop.id,
  label: loop.title.slice(0, MAX_LABEL),
  detail: loop.state,
  ...(loop.state === 'done' ? { closed: true } : {}),
});

/**
 * THE `~` MENU OF A FERRET'S COMPOSER (reference.catalog, key `~`): the machine's loops. The token is the loop's id (`L4`), the label its
 * name and the detail its state (`on`, `off`, `paused`, `halted`, `done`). The ferret's own loops come first, then the rest in the order the
 * list keeps. A DONE loop is `closed`: known, so `~L4` still proves and links, but not offered until its number is typed exactly.
 *
 * A query narrows by id or name, case ignored. `half` is the loops half, which exists only while the `rounds` plugin asks for it: with it
 * off there are no loops to offer, and the menu is empty, never an error. Only ids, names and states leave; nothing of a loop's goal or file.
 *
 * The demand is the one `GET /v1/loops` declares (`fleet` use), because this reads the same list; Conversation asks it of the caller before
 * `entries` runs, so a device narrowed off the fleet is refused here exactly as it is on the route, and learns no loop name.
 */
export const loopReferenceProvider = (half: () => Pick<LoopsApi, 'list'> | undefined): ReferenceCatalogProvider => ({
  demand: cap('fleet', 'use'),
  entries: async (input: ReferenceCatalogInput): Promise<readonly ReferenceCatalogEntry[]> => {
    const api = half();
    if (api === undefined) return [];
    const wanted = input.query?.trim().toLowerCase() ?? '';
    const limit = referenceCatalogLimit('~');
    const rows: LoopRow[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      pages += 1;
      const page = await api.list({ limit: PAGE, ...(cursor === undefined ? {} : { cursor }) });
      rows.push(...page.rows);
      cursor = page.nextCursor ?? undefined;
      // With no word typed the first `limit` rows are enough to show; with a word typed the match may be on any page, so read to the last (bounded).
    } while (cursor !== undefined && (wanted !== '' ? pages < MAX_PAGES : rows.length < limit));
    const matching = rows.filter(row => wanted === '' || `${row.id} ${row.title}`.toLowerCase().includes(wanted));
    return [
      ...matching.filter(row => row.creator === input.ferret),
      ...matching.filter(row => row.creator !== input.ferret),
    ]
      .slice(0, limit)
      .map(entryOf);
  },
});
