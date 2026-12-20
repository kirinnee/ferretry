/**
 * The ended-window rows (E14): how a window ended, kept until the board and then the lead are told. A row is written by the
 * SAME write that ends or stops the watch (`WatchStore.finish`, which calls {@link insertEnd}), and read and settled here.
 */
import { requestDigest, SELF_CALLER, type DbResult, type WorkerDb } from '@ferretry/kernel/worker-db';
import { epochMs, type Instant } from '@ferretry/std';
import { LoopsStoreError } from '../store.ts';
import type { EndFacts } from './window-end.ts';

/** What `finish` stores with the end of a watch: the facts, whom to tell, and whether the lead is told at all. */
export interface EndWrite {
  readonly facts: EndFacts;
  readonly lead: string;
  readonly notify: boolean;
  readonly at: Instant;
}

/** One row waiting to be told. */
export interface PendingEnd {
  readonly task: string;
  readonly generation: number;
  readonly lead: string;
  readonly facts: EndFacts;
  readonly notify: boolean;
  readonly endedAt: number;
  /** The board's answer in words, or `null` while the board has not been told. */
  readonly boardReason: string | null;
}

interface EndRow {
  readonly task: string;
  readonly generation: number;
  readonly lead: string;
  readonly state: EndFacts['state'];
  readonly canProve: number;
  readonly checks: number;
  readonly wakes: number;
  readonly expected: number;
  readonly notify: number;
  readonly endedAt: number;
  readonly boardReason: string | null;
}

/** The statement `finish` adds: the end of the watch is written with the watch's own end. */
export const insertEnd = (task: string, generation: number, end: EndWrite) => ({
  sql: `INSERT INTO window_ends (task, generation, lead, state, can_prove, checks, wakes, expected, notify, ended_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (task, generation) DO NOTHING`,
  params: [
    task,
    generation,
    end.lead,
    end.facts.state,
    end.facts.canProve ? 1 : 0,
    end.facts.checks,
    end.facts.wakes,
    end.facts.expected,
    end.notify ? 1 : 0,
    epochMs(end.at),
  ],
});

const unwrap = <T>(result: DbResult<T>): T => {
  if (!result.ok) throw new LoopsStoreError(result.error);
  return result.value;
};

export class WindowEndStore {
  constructor(private readonly db: WorkerDb) {}

  /** Rows still to be told, oldest first; one older than `notBeforeMs` is no longer offered (a lead told two days late is told nothing useful; a restart of the watch clears it). */
  async pending(limit: number, notBeforeMs: number): Promise<readonly PendingEnd[]> {
    const rows = unwrap(
      await this.db.page<EndRow>(
        `SELECT task, generation, lead, state, can_prove AS canProve, checks, wakes, expected, notify, ended_at AS endedAt,
                board_reason AS boardReason
           FROM window_ends WHERE ended_at >= ? ORDER BY ended_at, task LIMIT ?`,
        [notBeforeMs, limit],
      ),
    );
    return rows.map(row => ({
      task: row.task,
      generation: row.generation,
      lead: row.lead,
      facts: {
        state: row.state,
        canProve: row.canProve === 1,
        checks: row.checks,
        wakes: row.wakes,
        expected: row.expected,
      },
      notify: row.notify === 1,
      endedAt: row.endedAt,
      boardReason: row.boardReason,
    }));
  }

  /** The board answered: its words are kept, and the board is never asked again for this end. */
  async told(task: string, generation: number, reason: string): Promise<void> {
    await this.write(`told:${task}:${String(generation)}`, { op: 'told', task, generation, reason }, [
      {
        sql: 'UPDATE window_ends SET board_reason = ? WHERE task = ? AND generation = ? AND board_reason IS NULL',
        params: [reason, task, generation],
      },
    ]);
  }

  /** Everyone was told: the row goes. */
  async done(task: string, generation: number): Promise<void> {
    await this.write(`done:${task}:${String(generation)}`, { op: 'done', task, generation }, [
      { sql: 'DELETE FROM window_ends WHERE task = ? AND generation = ?', params: [task, generation] },
    ]);
  }

  private async write(
    requestId: string,
    payload: unknown,
    statements: readonly { readonly sql: string; readonly params: readonly unknown[] }[],
  ): Promise<void> {
    const answer = await this.db.mutate({
      request: { caller: SELF_CALLER, requestId, digest: requestDigest(payload), result: '{"ok":true}' },
      statements: [...statements],
      changes: [],
    });
    if (!answer.ok && answer.error.kind !== 'conflict') throw new LoopsStoreError(answer.error);
  }
}
