import type { ClaudeCore, Serves } from './core.ts';

/**
 * Whether anything still runs in the background after a turn of this ferret (`Harness.backgroundWork`). Claude says it itself:
 * its `Stop` report carries the word of its own `background_tasks` and `session_crons` lists (`turn-done-hook.ts`), kept by
 * the daemon for the one turn end it belongs to. No word, or an old one, is `unknown`: nobody is asked.
 */
export const backgroundPart = (_core: ClaudeCore): Serves<'backgroundWork'> => ({
  async backgroundWork(_ferret, input) {
    return input.report ?? 'unknown';
  },
});
