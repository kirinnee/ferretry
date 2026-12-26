import { describe, it } from 'bun:test';
import should from 'should';
import { LoopResultSchema, ResultRepair } from '../../../contract/index.ts';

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
