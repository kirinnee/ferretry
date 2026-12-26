import type { Clock } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import type { HeldPipeLimits } from '../../../contract/held-pipes.ts';

export interface EndGeneration {
  readonly clock: Clock;
  readonly limits: HeldPipeLimits;
  /** True once the agent is proved gone (it may read the exit file on the way). */
  readonly gone: () => Promise<boolean>;
  /** Tmux has proved the holder's pane is not there; an unreadable answer is not proof. */
  readonly paneAbsent: () => Promise<boolean>;
  /** The holder is gone and the agent lives: the daemon proves the leader and ends its group (TERM, grace, KILL). */
  readonly endLeader: () => Promise<void>;
}

/**
 * Waits for the HOLDER to end the agent (TERM to its group, grace, KILL: it was asked by the pane's end). An agent still there after
 * that, with the pane proved absent, has no holder any more: the daemon proves the leader (pid, start mark, own group) and ends the
 * group itself, once. False when the death cannot be proved in time.
 */
export async function endGeneration(deps: EndGeneration): Promise<boolean> {
  const holderWaitMs = deps.limits.stopGraceMs + 500;
  let byDaemon = false;
  for (let waited = 0; waited <= holderWaitMs + deps.limits.stopGraceMs + 1_000; waited += 25) {
    if (await deps.gone()) return true;
    if (!byDaemon && waited >= holderWaitMs && (await deps.paneAbsent())) {
      byDaemon = true;
      await deps.endLeader();
      continue;
    }
    await deps.clock.sleep(milliseconds(25));
  }
  return false;
}
