import { describe, expect, it } from 'bun:test';
import type { SeatFacts } from '../../daemon/lib/rebuild/ports.ts';
import { createSeatWords } from '../../daemon/lib/rebuild/words.ts';

const HEAD = 'c'.repeat(40);
const facts: SeatFacts = {
  task: 'F9',
  generation: 1,
  round: 3,
  of: 6,
  folder: '/work/try',
  base: 'a'.repeat(40),
  minutes: 90,
  plan: {
    title: 'limits',
    goals: [{ id: 'G1', text: 'a limit below zero is refused' }],
    checks: [{ command: 'bun test', proves: ['G1'] }],
    markdown: '# Plan',
  },
};

describe('what the late checks are told of a round', () => {
  it('should say that a round somebody did not come back to never came to a judgement', async () => {
    const quiet = createSeatWords({ ownerWords: async () => undefined });

    const text = await quiet.checkpointer({
      ...facts,
      rounds: [{ round: 1, sha: HEAD, unfinished: true, red: [], findings: [], needs: [] }],
    });

    expect(text).toContain('it never came to a judgement (somebody did not come back)');
  });
});
