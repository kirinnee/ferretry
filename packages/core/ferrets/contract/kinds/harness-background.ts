import type { BackgroundFact, BackgroundWorkInput } from '../over-without-done.ts';
import type { FerretId } from '@ferretry/kernel/contract';

/**
 * WHETHER ANYTHING STILL RUNS IN THE BACKGROUND AFTER A TURN is a fact of the harness, so it is one optional method of the
 * seam: `Harness` extends this interface, like every other optional member (`followed`, `transcriptTail`).
 *
 * `backgroundWork` answers `none` | `some` | `unknown` for ONE ferret, given the daemon's input ({@link BackgroundWorkInput}:
 * the word its own end-of-turn report carried while that is not old, and a read of its masked pane). Absent, or a throw, is
 * `unknown`, and a helper whose background is unknown is never asked whether its turn is over. Claude answers with its own
 * report; Codex reads its footer and its sub-agents' own rollouts.
 */
export interface HarnessBackground {
  backgroundWork?(ferret: FerretId, input: BackgroundWorkInput): Promise<BackgroundFact>;
}
