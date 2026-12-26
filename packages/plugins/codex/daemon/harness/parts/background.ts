import type { HarnessPart } from './context.ts';
import { codexBackground } from '../../lib/background-work.ts';

/**
 * Whether anything still runs in the background after a turn of this ferret: background terminals named by Codex's own
 * footer, and sub-agents its rollout names that have not ended (`lib/background-work.ts`). Anything unreadable is `unknown`,
 * and a helper whose background is unknown is never asked whether its turn is over.
 */
export const backgroundPart: HarnessPart<'backgroundWork'> = ({ rollouts }) => ({
  async backgroundWork(ferret, input) {
    try {
      return await codexBackground({ screen: await input.screen(), read: await rollouts.rolloutReader(ferret) });
    } catch {
      return 'unknown';
    }
  },
});
