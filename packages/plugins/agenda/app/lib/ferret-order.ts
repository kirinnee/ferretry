/**
 * THE ONE ORDER OF ONE FERRET'S ITEMS (the owner: "it should always be a queue, and it should always be behind"): what the machine did not take first,
 * then the questions, then the Got its; inside each the urgent ones first and then the one that waited longest, so a new item goes behind.
 *
 * The item a ferret opens at, `‹ 1 of 4 ›`, the arrows, the item after an answer, the press on a ferret's number and the lists of one ferret all ask
 * here. Two orders were how a ferret opened at "2 of 4". The Inbox over every ferret has its own (`places.ts` `inboxRows`).
 */

import type { AskRow } from '../../contract/index.ts';
import { boardOf } from './ask-answer.ts';
import { oldestFirst } from './first-item.ts';
import { inboxRows, type InboxFilter } from './places.ts';
import { refusedFirst } from './refused-first.ts';

export type Refusals = readonly { readonly itemId?: string }[];

export const ferretOrder = (rows: readonly AskRow[], refusals: Refusals): readonly AskRow[] =>
  refusedFirst(oldestFirst(rows), refusals);

/** The open items of `ferret` under one filter, in that order, from a list that may hold every ferret's. */
export const ferretItems = (
  rows: readonly AskRow[],
  ferret: string,
  filter: Exclude<InboxFilter, 'done'>,
  refusals: Refusals,
): readonly AskRow[] =>
  ferretOrder(
    inboxRows(rows, filter).filter(row => boardOf(row) === ferret),
    refusals,
  );
