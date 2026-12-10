/**
 * The statements that put a card, an event, a link and a counter into `board.sqlite`, in one place so the store and
 * anything that fills a board file from outside it (the one-time v4 converter) use the same text: a table or column
 * rename is made here and moves both. Pure text; no database.
 */
import { CARD_COLUMNS } from './card-rows.ts';

/** The `tasks` columns, comma separated, in the order `cardParams` yields them. */
export const COLUMN_LIST = CARD_COLUMNS.join(', ');
const PLACEHOLDERS = CARD_COLUMNS.map(() => '?').join(', ');

/** A new card at version 1 (parameters: `cardParams(row)`). */
export const INSERT_TASK_SQL = `INSERT INTO tasks (${COLUMN_LIST}, version) VALUES (${PLACEHOLDERS}, 1)`;
/** One history event (parameters: `eventParams(id, event)`). */
export const INSERT_EVENT_SQL =
  'INSERT INTO card_events (card_id, seq, at, who, kind, bulk, text, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)';
/** One link row (parameters: a `LinkRow`). */
export const INSERT_LINK_SQL =
  'INSERT OR IGNORE INTO card_links (card_id, kind, ref, state, state_at) VALUES (?, ?, ?, ?, ?)';
/** A counter that does not exist yet: its prefix and the NEXT number to hand out. */
export const INSERT_COUNTER_SQL = 'INSERT INTO counters (prefix, next) VALUES (?, ?)';
/** The `focus_rows` columns: ferret, task, anchor, skip reason, skip instant. */
export const FOCUS_COLUMNS = 'ferret, task, anchor, skip_reason, skip_at';
