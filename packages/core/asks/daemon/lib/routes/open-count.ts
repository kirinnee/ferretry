import { type AskFindQuery, type AskRow, FIND_MAX_LIMIT, type Page } from '../../../contract/v2/index.ts';

/** How many items of a ferret stand open for the owner now, and how many they put off. */
export interface OpenCount {
  readonly open: number;
  readonly putOff: number;
}

/** A topic asks nothing, and neither does a notice that only tells or that waits on its ferret: the Agenda's own number leaves them out too. */
const asks = (row: AskRow): boolean =>
  row.type !== 'topic' && !(row.type === 'notice' && (row.told === true || row.waiting === 'ferret'));

/**
 * The open items of `ferret`, counted over the rows the Agenda's page lists (the board snapshot leaves out every item written on the Agenda, so its
 * `count` is no such number). `ownOnly`: a ferret or a lead that asks is told of what this ferret raised, never that somebody else asks about it.
 */
export async function openCount(
  find: (query: AskFindQuery) => Promise<Page<AskRow>>,
  ferret: string,
  ownOnly: boolean,
): Promise<OpenCount> {
  let open = 0;
  let putOff = 0;
  let cursor: string | undefined;
  do {
    const page = await find({
      in: `ferret:${ferret}`,
      state: ['open'],
      limit: FIND_MAX_LIMIT,
      ...(cursor === undefined ? {} : { cursor }),
    });
    for (const row of page.rows) {
      if (!asks(row) || (ownOnly && row.from !== ferret)) continue;
      if (row.waiting === 'snoozed') putOff += 1;
      else open += 1;
    }
    cursor = page.next ?? undefined;
  } while (cursor !== undefined);
  return { open, putOff };
}
