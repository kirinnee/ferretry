import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RegisterOp, SendProof, TranslatorOutput, UnifiedRecord } from '@ferretry/core-ferrets/contract';
import { readPlan, type ReadPlan } from '../../../tail/lib/cursor.ts';
import type { OpenCodeRow } from '../../../tail/lib/rows.ts';
import { createOpenCodeTranslator } from '../../../tail/lib/translator.ts';

const FIXTURES = join(import.meta.dir, '../../fixtures/tail/opencode-2.4.5');

/** One captured change of a row, as the poller printed it (invented words; ids renamed). */
interface Capture {
  readonly table: 'msg' | 'part' | 'sess';
  readonly id: string;
  readonly session?: string;
  readonly type?: string;
  readonly seq?: number;
  readonly call_id?: string | null;
  readonly time_updated: number;
  readonly data?: unknown;
  readonly busy?: number | null;
  readonly idle?: number | null;
  readonly outcome?: string | null;
}

/** A captured change as the row the Tail host's reader hands over (`messageId` and `ordinal` are the part's own key). */
export function rowOf(capture: Capture): OpenCodeRow {
  if (capture.table === 'msg')
    return {
      table: 'message',
      id: capture.id,
      type: capture.type ?? '',
      timeUpdated: capture.time_updated,
      data: capture.data,
    };
  if (capture.table === 'part') {
    const [messageId = '', ordinal = '0'] = capture.id.split('#');
    return {
      table: 'part',
      messageId,
      ordinal: Number(ordinal),
      type: capture.type ?? '',
      callId: capture.call_id ?? null,
      timeUpdated: capture.time_updated,
      data: capture.data,
    };
  }
  return {
    table: 'session',
    timeBusy: capture.busy ?? null,
    timeIdle: capture.idle ?? null,
    idleOutcome: capture.outcome ?? null,
    timeUpdated: capture.time_updated,
  };
}

export const capture = (name: string): readonly OpenCodeRow[] =>
  readFileSync(join(FIXTURES, `${name}.jsonl`), 'utf8')
    .split('\n')
    .filter(line => line !== '')
    .map(line => rowOf(JSON.parse(line) as Capture));

export const keyOf = (row: OpenCodeRow): string =>
  row.table === 'message' ? `m|${row.id}` : row.table === 'part' ? `p|${row.messageId}|${row.ordinal}` : 's';

/** The select the Tail host runs: every row at or after `mark`, and every row of an open message (read by key). Latest version of each. */
export function select(db: ReadonlyMap<string, OpenCodeRow>, plan: ReadPlan): readonly OpenCodeRow[] {
  const open = new Set(plan.openMessages);
  return [...db.values()]
    .filter(row => {
      if (row.timeUpdated >= plan.mark) return true;
      if (row.table === 'message') return open.has(row.id);
      return row.table === 'part' && open.has(row.messageId);
    })
    .sort((a, b) => a.timeUpdated - b.timeUpdated);
}

export const translator = createOpenCodeTranslator();

export const translate = (events: readonly OpenCodeRow[], cursor?: string): TranslatorOutput =>
  translator.translate({ input: { source: 'protocol', events }, cursor });

export interface Replay {
  readonly records: readonly UnifiedRecord[];
  readonly registers: readonly RegisterOp[];
  readonly proofs: readonly SendProof[];
  readonly cursors: readonly string[];
  readonly outputs: readonly TranslatorOutput[];
}

/**
 * Plays the captured changes into a database one change at a time and polls after every `every`-th change (and after the last), the
 * way the host does: reading from the cursor's plan. A poll sees only the latest version of each row.
 */
export function replay(rows: readonly OpenCodeRow[], every = 1): Replay {
  const db = new Map<string, OpenCodeRow>();
  const outputs: TranslatorOutput[] = [];
  let cursor: string | undefined;
  rows.forEach((row, index) => {
    db.set(keyOf(row), row);
    if ((index + 1) % every !== 0 && index !== rows.length - 1) return;
    const out = translate(select(db, readPlan(cursor)), cursor);
    cursor = out.cursor;
    outputs.push(out);
  });
  return {
    records: outputs.flatMap(out => out.records),
    registers: outputs.flatMap(out => out.registers),
    proofs: outputs.flatMap(out => out.proofs),
    cursors: outputs.map(out => out.cursor),
    outputs,
  };
}

/** A hand-built message row. */
export const message = (id: string, type: string, timeUpdated: number, data: Record<string, unknown>): OpenCodeRow => ({
  table: 'message',
  id,
  type,
  timeUpdated,
  data,
});

/** A hand-built part row. */
export const part = (
  messageId: string,
  ordinal: number,
  type: string,
  timeUpdated: number,
  data: Record<string, unknown>,
  callId: string | null = null,
): OpenCodeRow => ({ table: 'part', messageId, ordinal, type, callId, timeUpdated, data });
