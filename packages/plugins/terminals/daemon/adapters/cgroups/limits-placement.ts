import type { FerretId } from '@ferretry/kernel/contract';
import { err, ok, type Result } from '@ferretry/std';
import type { PlacementApi } from '../../../contract/index.ts';
import { failureText } from '../../lib/cgroups/index.ts';

/** What the placement asks of the ferret limits: the planner's own `command` (the argv a ferret's child must exec). */
export interface LimitsLaunch {
  command(ferret: string, command: readonly string[]): Promise<readonly string[]>;
}

/**
 * Terminals' PLACEMENT port over the ferret limits (docs/ferret-limits.md): the SAME planner that wraps a ferret's tmux pane answers
 * for any other child of that ferret (an ACP agent), so one rule decides where a ferret's processes run: its own memory-capped slice
 * on Linux, a lowered priority on macOS, and nothing at all when limits are off or the ferret is exempt.
 *
 * The planner THROWS only when the owner wrote `enabled: true` and the host cannot honour it, and that is the one refusal this
 * returns, as a result: the caller must not start the child.
 */
export class LimitsPlacement implements PlacementApi {
  constructor(private readonly limits: LimitsLaunch) {}

  async place(ferret: FerretId, command: readonly string[]): Promise<Result<readonly string[], string>> {
    try {
      return ok(await this.limits.command(ferret, command));
    } catch (error) {
      return err(failureText(error));
    }
  }
}
