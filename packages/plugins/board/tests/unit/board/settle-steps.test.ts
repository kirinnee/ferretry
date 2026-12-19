/** A ferret's archive settles the clash queue after it moved steps (3487 fix round 7). */
import { describe, it } from 'bun:test';
import should from 'should';
import { settlingSteps } from '../../../daemon/lib/retention/index.ts';

describe('settlingSteps', () => {
  it('should settle after steps were archived or given back, and not after none', async () => {
    const settled: string[] = [];
    const board = {
      settle: async () => {
        settled.push('settled');
      },
    };
    should(await settlingSteps(async () => 0, board)({})).equal(0);
    should(settled).eql([]);
    should(await settlingSteps(async () => 2, board)({})).equal(2);
    should(settled).have.length(1);
  });
});
