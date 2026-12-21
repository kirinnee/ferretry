import { createHash } from 'node:crypto';
import type { AskFindQuery, AskRow, AsksApiV2 } from '@ferretry/core-asks/contract/v2';

/** A Find walk reads at most this many pages (200 rows each): a board that long is a bug, and the caller says so. */
const MAX_PAGES = 20;

/** Every row a query matches, page by page. Throws when Asks cannot be read or the walk never ends. */
export async function findAll(
  asks: AsksApiV2,
  query: Omit<AskFindQuery, 'cursor' | 'limit'>,
): Promise<readonly AskRow[]> {
  const rows: AskRow[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const read = await asks.find({ ...query, limit: 200, ...(cursor === undefined ? {} : { cursor }) });
    rows.push(...read.rows);
    if (read.next === null) return rows;
    cursor = read.next;
  }
  throw new Error(`more than ${String(MAX_PAGES * 200)} asks match one query`);
}

/** Every kind of ask that wants an answer: not a notice, not a task. */
export const QUESTION_TYPES = ['yesno', 'permission', 'choice', 'review', 'reply', 'form', 'input'] as const;

/**
 * A request id minted from what the request IS (the same act again is the same id, so a retry replays), and from
 * `parts` the caller chooses. Letters, digits and `-` only: a request id has a small alphabet.
 */
export const requestIdOf = (...parts: readonly string[]): string =>
  `w-${createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 40)}`;

/** The body of every tab of one ask, page by page (a long tab comes as consecutive parts). Throws when a tab cannot be read or the walk never ends. */
export async function readAllTabs(asks: AsksApiV2, ask: string): Promise<readonly string[]> {
  const bodies: string[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const read = await asks.child(ask as never, 'tabs', { limit: 200, ...(cursor === undefined ? {} : { cursor }) });
    bodies.push(...read.rows.map(tab => tab.body));
    if (read.next === null) return bodies;
    cursor = read.next;
  }
  throw new Error(`more than ${String(MAX_PAGES * 200)} tab rows in one ask`);
}
