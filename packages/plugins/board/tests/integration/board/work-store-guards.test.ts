/**
 * Work wiring E1: the store's defensive answers, in the group that owns the store adapters. Each one guards a state the
 * store's own writes never make (a worker error other than too-large, a row body that is not JSON, a spec summary with no
 * stored text, a depth-guard miss for a task with no local parent), so these call the adapter functions directly.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import type { DbResult } from '@ferretry/kernel/worker-db';
import { gatherRows } from '../../../daemon/adapters/store/gather-rows.ts';
import type { CardRow } from '../../../daemon/adapters/store/card-rows.ts';
import type { BoardDb } from '../../../daemon/adapters/store/lazy-db.ts';
import { MAX_TASK_ROW_BYTES, requireRowBudget } from '../../../daemon/adapters/store/row-budget.ts';
import { specStatements } from '../../../daemon/adapters/store/work-rows.ts';
import { WorkTree } from '../../../daemon/adapters/store/work-tree.ts';
import { BoardError, BoardUnavailableError } from '../../../daemon/lib/board/index.ts';
import { workTask } from '../../support/work.ts';

describe('the Work store refuses what its own writes never make', () => {
  it('should hand back a worker error that is not too-large, and a single row that is still too large', async () => {
    const busy = await gatherRows<number, number>({
      wanted: 3,
      start: undefined,
      read: async (): Promise<DbResult<readonly number[]>> => ({ ok: false, error: { kind: 'busy' } }),
      cursorOf: row => row,
    });
    should(busy).match({ ok: false, error: { kind: 'busy' } });

    const asks: number[] = [];
    const tooLarge = await gatherRows<number, number>({
      wanted: 4,
      start: undefined,
      read: async (_after, limit): Promise<DbResult<readonly number[]>> => {
        asks.push(limit);
        return { ok: false, error: { kind: 'too-large', bytes: 2, cap: 1 } };
      },
      cursorOf: row => row,
    });
    should(tooLarge).match({ ok: false, error: { kind: 'too-large' } });
    should(asks).eql([4, 2, 1]);
  });

  it('should name the body as the largest part when a row over the budget holds a body that is not JSON', () => {
    const row = { body: 'x'.repeat(MAX_TASK_ROW_BYTES + 1) } as unknown as CardRow;
    should(() => requireRowBudget(workTask(), row)).throw(BoardError, { message: /the largest part is its body/ });
  });

  it('should refuse a spec summary when the stored version has no text to check it against', () => {
    const summary = { version: 1, bytes: 3 };
    const task = workTask({ spec: summary });
    const before = workTask({ spec: summary });
    should(() => specStatements(task, before)).throw(BoardError, { message: /has no stored text for spec version 1/ });
  });

  it('should refuse plainly when the depth guard misses for a task with no local parent', async () => {
    const tree = new WorkTree(
      {} as BoardDb,
      () => undefined,
      () => '2026-12-16T00:00:00.000Z',
    );
    const missed = { ok: false, error: { kind: 'stale', statement: 0, expected: 1, changes: 0 } } as const;
    const refused = await tree.refuse(missed, workTask(), 0).then(
      () => undefined,
      (error: unknown) => error,
    );
    should(refused)
      .be.instanceOf(BoardUnavailableError)
      .and.match({ detail: /no local parent/ });
  });
});
