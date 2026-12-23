import { codexStartFailure } from '../../lib/start-screen.ts';
import type { HarnessPart } from './context.ts';

/** A start that failed, told in words. */
export const startFailurePart: HarnessPart<'startFailure'> = () => {
  return {
    // A start that failed says what Codex was showing: no network, or a question of its own. The sentence is fixed text; the
    // screen is only matched, never quoted.
    startFailure: screen => codexStartFailure(screen),
  };
};
