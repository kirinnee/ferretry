/**
 * The refusals of the Work E1 store adapters that a write through the whole store never reaches: the page reader giving
 * up on a row that is too large alone, the row budget naming a body it cannot parse, the spec statements refusing a
 * summary whose text was never stored, and the tree guard failing for a task with no local parent. Each is driven at
 * its own seam, so the sentence a caller would see is the one asserted.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import type { DbFailure, DbResult } from '@ferretry/kernel/worker-db';
import { BoardError, BoardUnavailableError } from '../../../daemon/lib/board/index.ts';
import { gatherRows } from '../../../daemon/adapters/store/gather-rows.ts';
import type { CardRow } from '../../../daemon/adapters/store/card-rows.ts';
import { MAX_TASK_ROW_BYTES, requireRowBudget } from '../../../daemon/adapters/store/row-budget.ts';
import { specStatements } from '../../../daemon/adapters/store/work-rows.ts';
import { WorkTree } from '../../../daemon/adapters/store/work-tree.ts';
import type { BoardDb } from '../../../daemon/adapters/store/lazy-db.ts';
import { specBytes, type Task } from '../../../contract/index.ts';
import { workTask } from '../../support/work.ts';

/** The error a promise rejects with (fails when it resolves). */
const rejection = async (promise: Promise<unknown>): Promise<unknown> => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the promise to reject');
};

const TOO_LARGE: DbFailure = { kind: 'too-large', bytes: 2_000_000, cap: 1_000_000 };

describe('gatherRows', () => {
  it('should hand back the too-large answer unchanged when a single row is already too large', async () => {
    // Arrange: nothing can be halved below one row, so the reader may not loop
    const asked: number[] = [];
    const answer: DbResult<readonly string[]> = { ok: false, error: TOO_LARGE };

    // Act
    const gathered = await gatherRows<string, string>({
      wanted: 1,
      start: undefined,
      read: async (_after, limit) => {
        asked.push(limit);
        return answer;
      },
      cursorOf: row => row,
    });

    // Assert
    should(gathered).equal(answer);
    should(asked).deepEqual([1]);
  });

  it('should halve a too-large page down to one row and then give up with that same answer', async () => {
    // Arrange
    const asked: number[] = [];

    // Act
    const gathered = await gatherRows<string, string>({
      wanted: 4,
      start: undefined,
      read: async (_after, limit) => {
        asked.push(limit);
        return { ok: false, error: TOO_LARGE };
      },
      cursorOf: row => row,
    });

    // Assert
    should(gathered).deepEqual({ ok: false, error: TOO_LARGE });
    should(asked).deepEqual([4, 2, 1]);
  });

  it('should hand back any other failure at once', async () => {
    // Arrange
    const failure: DbFailure = { kind: 'busy' } as unknown as DbFailure;
    let reads = 0;

    // Act
    const gathered = await gatherRows<string, string>({
      wanted: 10,
      start: undefined,
      read: async () => {
        reads += 1;
        return { ok: false, error: failure };
      },
      cursorOf: row => row,
    });

    // Assert
    should(gathered).deepEqual({ ok: false, error: failure });
    should(reads).equal(1);
  });
});

describe('requireRowBudget', () => {
  it('should name "its body" as the largest part when the stored body is not JSON', () => {
    // Arrange: a Work task whose row is over the budget with a body no parser reads
    const task = workTask({ stage: 'spec' }, { id: 'F1', owner: 'lead' });
    const row = { id: 'F1', body: `{ not json ${'x'.repeat(MAX_TASK_ROW_BYTES)}` } as unknown as CardRow;

    // Act
    const refused = (): void => requireRowBudget(task, row);

    // Assert
    should(refused).throw(BoardError, { code: 'invalid' });
    should(refused).throw(/the largest part is its body\)/u);
  });

  it('should not measure a task that carries no work block', () => {
    // Arrange
    const task = workTask({}, { id: 'F2', owner: 'lead' });
    const legacy: Task = { ...task, work: undefined };
    const row = { id: 'F2', body: 'x'.repeat(MAX_TASK_ROW_BYTES + 1) } as unknown as CardRow;

    // Act + Assert
    should(() => requireRowBudget(legacy, row)).not.throw();
  });
});

describe('specStatements', () => {
  const withSpec = (spec: NonNullable<Task['work']>['spec']): Task =>
    workTask({ stage: 'spec', spec }, { id: 'F1', owner: 'lead' });

  it('should refuse a summary whose version has no stored text to check it against', () => {
    // Arrange: the task before the write holds version 2's summary, but no text for it
    const text = 'the spec';
    const before = withSpec({ version: 2, bytes: specBytes(text) });
    const task = withSpec({ version: 2, bytes: specBytes(text) });

    // Act
    const refused = (): unknown => specStatements(task, before);

    // Assert
    should(refused).throw(BoardError, { code: 'invalid' });
    should(refused).throw('&F1 has no stored text for spec version 2, so its summary cannot be checked');
  });

  it('should accept a summary that describes the stored text, and write nothing', () => {
    // Arrange
    const text = 'the spec';
    const before = withSpec({ version: 2, bytes: specBytes(text), markdown: text });
    const task = withSpec({ version: 2, bytes: specBytes(text) });

    // Act
    const statements = specStatements(task, before);

    // Assert
    should(statements).deepEqual([]);
  });

  it('should refuse a summary whose size is not the size of the stored text', () => {
    // Arrange
    const text = 'the spec';
    const before = withSpec({ version: 2, bytes: specBytes(text), markdown: text });
    const task = withSpec({ version: 2, bytes: specBytes(text) + 5 });

    // Act
    const refused = (): unknown => specStatements(task, before);

    // Assert
    should(refused).throw(/names a spec of 13 bytes, but the stored text of version 2 is 8 bytes/u);
  });

  it('should refuse a new version that arrives with no text', () => {
    // Arrange
    const before = withSpec({ version: 2, bytes: 8, markdown: 'the spec' });
    const task = withSpec({ version: 3, bytes: 8 });

    // Act + Assert
    should(() => specStatements(task, before)).throw(BoardUnavailableError);
  });
});

describe('WorkTree.refuse', () => {
  const stale = (statement: number): DbResult<unknown> => ({
    ok: false,
    error: { kind: 'stale', statement, expected: 1, changes: 0 },
  });
  const tree = (reads: string[], parent: string | undefined): WorkTree => {
    const db = {
      read: async (sql: string) => {
        reads.push(sql);
        return { ok: true, value: [{ n: 3 }] };
      },
    } as unknown as BoardDb;
    return new WorkTree(
      db,
      () => parent,
      () => '2026-12-16T00:00:00.000Z',
    );
  };
  const task = workTask({ stage: 'spec' }, { id: 'F9', owner: 'lead' });

  it('should fail as unavailable when the depth guard missed for a task with no local parent', async () => {
    // Arrange
    const reads: string[] = [];
    const subject = tree(reads, undefined);

    // Act
    const refused = await rejection(subject.refuse(stale(2), task, 2));

    // Assert
    should(refused).be.instanceOf(BoardUnavailableError);
    should((refused as BoardUnavailableError).detail).equal('a task tree guard failed for a task with no local parent');
    should(reads).deepEqual([]);
  });

  it('should name the depth limit and what the write would have made when the parent is local', async () => {
    // Arrange: three above and three below, so the write would make a tree six deep
    const subject = tree([], 'F1');

    // Act
    const refused = await rejection(subject.refuse(stale(2), task, 2));

    // Assert
    should(refused).be.instanceOf(BoardError);
    should((refused as BoardError).code).equal('invalid');
    should((refused as BoardError).message).match(
      /&F9 cannot sit under &F1: a task tree is at most 64 levels deep, and this would make it 6/u,
    );
  });

  it('should say nothing when the answer was a success, another failure or another statement', async () => {
    // Arrange
    const reads: string[] = [];
    const subject = tree(reads, 'F1');

    // Act
    await subject.refuse({ ok: true, value: null }, task, 2);
    await subject.refuse(stale(1), task, 2);
    await subject.refuse(stale(2), task, undefined);
    await subject.refuse({ ok: false, error: TOO_LARGE }, task, 2);

    // Assert
    should(reads).deepEqual([]);
  });
});
