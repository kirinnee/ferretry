import type { GhRunnerDeps } from '../../daemon/features/gh-run/gh-runner.ts';

/** For a runner whose tests ask nobody: a command that stands at Ask me would be refused in this one word. */
export const unusedAsking: GhRunnerDeps['asking'] = {
  decide: async () => ({ refused: 'unused' }),
  spend: async () => ({ refused: 'unused' }),
  own: async () => 'unused',
  letThrough: () => {
    throw new Error('unused');
  },
};
