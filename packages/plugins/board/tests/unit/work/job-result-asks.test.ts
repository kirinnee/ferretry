import { describe, it } from 'bun:test';
import should from 'should';
import { LoopResultSchema, ResultRepair } from '../../../contract/index.ts';
import { boardKeyOf } from '../../../daemon/adapters/asks.ts';
import { UnreviewedAsks } from '../../../daemon/adapters/unreviewed-asks.ts';

const T = (minute: number): string => `2026-12-24T10:${String(minute).padStart(2, '0')}:00.000Z`;

/** An Asks that holds rows of items under their raise keys, any state. */
const asksWith = (rows: readonly { id: string; at: string; entry: string }[]) =>
  new UnreviewedAsks({
    find: async (query: { keyPrefix?: string }) => ({
      rows: rows
        .filter(row => boardKeyOf(row.entry).startsWith(query.keyPrefix ?? ''))
        .map(row => ({ id: row.id, at: row.at })),
      next: null,
    }),
    show: async (id: string) => ({ raiseKey: boardKeyOf(rows.find(row => row.id === id)?.entry ?? '') }),
  } as never);

describe('a result item raised since a time', () => {
  const asks = asksWith([
    { id: 'a1', at: T(2), entry: 'result:F1:100' },
    { id: 'a2', at: T(0), entry: 'result:F2:100' },
  ]);
  it('should be found by the task’s prefix, from the time on', async () => {
    should(await asks.raisedSince('result:F1:', T(1))).be.true();
    should(await asks.raisedSince('result:F1:', T(2))).be.true();
  });
  it('should not be found when it is older, or of another task', async () => {
    should(await asks.raisedSince('result:F1:', T(3))).be.false();
    should(await asks.raisedSince('result:F2:', T(1))).be.false();
    should(await asks.raisedSince('result:F3:', T(0))).be.false();
  });
});

describe('what a loop hands the board', () => {
  it('should be words, checks and notes in lines, with the time of the pass', () => {
    const ok = { at: 5, words: 'It passed.', checks: ['unit tests'], notes: ['one unused import'] };
    should(LoopResultSchema.safeParse(ok).success).be.true();
    for (const bad of [
      { ...ok, at: 0 },
      { ...ok, words: '' },
      { ...ok, notes: [''] },
      { ...ok, extra: 1 },
    ])
      should(LoopResultSchema.safeParse(bad).success).be.false();
  });
  it('should name a hook Loops contributes to', () => {
    should(ResultRepair.name).equal('board.result-repair');
    should(ResultRepair.mode).equal('contribute');
  });
});
