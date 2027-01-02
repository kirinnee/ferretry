import type { AskRow } from './find.ts';

/**
 * One open item of a ferret as its list names it: the row the Agenda's own list for that ferret draws, without the parts only a page needs. The ferret is
 * `from` when it raised the item itself; an item of the program is about the ferret and names none.
 */
export type OpenItem = Pick<
  AskRow,
  'id' | 'type' | 'title' | 'waiting' | 'snoozedUntil' | 'from' | 'raisedBy' | 'at' | 'reply'
>;

/** What `GET /v1/ferrets/:ferretId/agenda?list=open` answers: every open item of the ferret, oldest first, and how many of them wait or are put off. */
export interface OpenItems {
  readonly items: readonly OpenItem[];
  readonly open: number;
  readonly putOff: number;
}
