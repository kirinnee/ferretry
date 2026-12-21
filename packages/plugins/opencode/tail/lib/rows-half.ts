import type { RawRow, RowsDescriptor, RowsHalf } from '@ferretry/core-ferrets/contract';
import { readPlan } from './cursor.ts';
import type { OpenCodeRow } from './rows.ts';

/**
 * Which tables and columns of OpenCode's own database the Tail host may read, as data. Nothing else of the file is named: the
 * `credential`, `account` and `control_account` tables are never read, and neither is any column not listed here.
 */
export const OPENCODE_ROWS: RowsDescriptor = {
  session: {
    table: 'session_v2',
    key: 'id',
    columns: ['time_busy', 'time_idle', 'idle_outcome', 'time_updated'],
  },
  messages: {
    table: 'session_message',
    session: 'session_id',
    time: 'time_updated',
    key: ['id'],
    parent: 'id',
    columns: ['id', 'type', 'time_updated', 'data'],
  },
  parts: {
    table: 'session_part',
    session: 'session_id',
    time: 'time_updated',
    key: ['message_id', 'ordinal'],
    parent: 'message_id',
    columns: ['message_id', 'ordinal', 'type', 'call_id', 'time_updated', 'data'],
  },
};

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 ? value : undefined;
const whole = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
const orNull = (value: unknown): number | null => whole(value) ?? null;

/** The row's JSON column; text that is not JSON is `undefined` (the translator counts a row it cannot read). */
function parsed(value: unknown): unknown {
  if (typeof value !== 'string') return undefined;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

/** One raw row as the translator's own row, or `undefined` for a row without the key and time that make it a row at all. */
function rowOf(row: RawRow): OpenCodeRow | undefined {
  const c = row.columns;
  const timeUpdated = whole(c.time_updated);
  if (timeUpdated === undefined) return undefined;
  if (row.table === 'session')
    return {
      table: 'session',
      timeBusy: orNull(c.time_busy),
      timeIdle: orNull(c.time_idle),
      idleOutcome: text(c.idle_outcome) ?? null,
      timeUpdated,
    };
  if (row.table === 'message') {
    const id = text(c.id);
    return id === undefined
      ? undefined
      : { table: 'message', id, type: typeof c.type === 'string' ? c.type : '', timeUpdated, data: parsed(c.data) };
  }
  const messageId = text(c.message_id);
  const ordinal = whole(c.ordinal);
  return messageId === undefined || ordinal === undefined
    ? undefined
    : {
        table: 'part',
        messageId,
        ordinal,
        type: typeof c.type === 'string' ? c.type : '',
        callId: text(c.call_id) ?? null,
        timeUpdated,
        data: parsed(c.data),
      };
}

/** OpenCode's rows half: the descriptor, where to read from (the translator's own cursor), and the rows as the translator takes them. */
export const opencodeRowsHalf: RowsHalf = {
  descriptor: OPENCODE_ROWS,
  plan: cursor => ({ openMessages: readPlan(cursor).openMessages }),
  events: rows => rows.flatMap(row => rowOf(row) ?? []),
};
