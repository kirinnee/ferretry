import { FERRET_NOTICE_SENTENCES } from '../../../contract/ferret-notice.ts';
import {
  type AskFindQuery,
  type AskRow,
  FIND_MAX_LIMIT,
  type OpenItem,
  type OpenItems,
  type Page,
} from '../../../contract/v2/index.ts';
import type { Cover } from './visibility.ts';

/** A notice that only tells, or that waits on its ferret, asks nothing: the Agenda's own number leaves it out too. */
const asks = (row: AskRow): boolean => !(row.type === 'notice' && (row.told === true || row.waiting === 'ferret'));

/** What a list says of a row; a ferret reads the fixed sentence in place of the words of a Warden ask, as on its board. */
const itemOf = (row: AskRow, cover: Cover): OpenItem => ({
  id: row.id,
  type: cover === 'project' ? 'notice' : row.type,
  title: cover === 'project' ? FERRET_NOTICE_SENTENCES.subject : row.title,
  waiting: row.waiting,
  at: row.at,
  raisedBy: row.raisedBy,
  ...(row.snoozedUntil === undefined ? {} : { snoozedUntil: row.snoozedUntil }),
  ...(row.from === undefined ? {} : { from: row.from }),
  ...(row.reply === undefined ? {} : { reply: row.reply }),
});

/**
 * The open items of `ferret`, oldest first, and their number: the rows the app lists in the chat of that ferret, whether an item names a topic or none (the
 * board snapshot leaves out every item written on the Agenda, so it is no such list). A topic asks nothing and is no item. `coverOf` says what the caller may
 * read of a row: what it may not know of is neither listed nor counted.
 */
export async function openItems(
  find: (query: AskFindQuery) => Promise<Page<AskRow>>,
  ferret: string,
  coverOf: (row: AskRow) => Promise<Cover>,
): Promise<OpenItems> {
  const items: OpenItem[] = [];
  let open = 0;
  let putOff = 0;
  let cursor: string | undefined;
  do {
    const page = await find({
      in: `ferret:${ferret}`,
      state: ['open'],
      sort: 'at',
      limit: FIND_MAX_LIMIT,
      ...(cursor === undefined ? {} : { cursor }),
    });
    for (const row of page.rows) {
      const cover = row.type === 'topic' ? 'omit' : await coverOf(row);
      if (cover === 'omit') continue;
      items.push(itemOf(row, cover));
      if (!asks(row)) continue;
      if (row.waiting === 'snoozed') putOff += 1;
      else open += 1;
    }
    cursor = page.next ?? undefined;
  } while (cursor !== undefined);
  return { items, open, putOff };
}
