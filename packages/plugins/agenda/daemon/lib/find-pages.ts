import type { AsksApiV2, AskFindQuery, AskRow } from '@ferretry/core-asks/contract/v2';

/** The most pages one read walks: every list here is bounded, never "everything" (PLAN §2.1). */
const MAX_FIND_PAGES = 5;

/** What a bounded walk read, and whether more was left behind. */
export interface FoundRows {
  readonly rows: readonly AskRow[];
  readonly truncated: boolean;
}

/** Reads up to `pages` pages of one query (200 rows each). A failing page rejects: a caller that must be safe reads that as "unknown". */
export async function readRows(
  asks: Pick<AsksApiV2, 'find'>,
  query: AskFindQuery,
  pages: number = MAX_FIND_PAGES,
): Promise<FoundRows> {
  const rows: AskRow[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < pages; page += 1) {
    const read = await asks.find({ ...query, limit: query.limit ?? 200, ...(cursor === undefined ? {} : { cursor }) });
    rows.push(...read.rows);
    if (read.next === null) return { rows, truncated: false };
    cursor = read.next;
  }
  return { rows, truncated: true };
}
