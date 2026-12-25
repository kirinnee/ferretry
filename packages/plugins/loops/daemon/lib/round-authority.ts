/**
 * WHO MAY SPEAK IN A ROUND (E9). Only a reviewer ferret that the engine started FOR THAT ROUND: a role row says so (the engine
 * writes it when it starts the ferret, with the lead it started it under), and the ferret's live lead must still be that lead
 * (lineage, so a ferret that merely knows a task id, or a role row's id reused by another ferret, never passes). The owner and any
 * other ferret are refused: a round's verdicts are evidence the judge reads, and the person who wants to change one rules on it
 * (`fy round rule`), they do not add a reviewer's voice.
 */
import type { LoopCaller } from './caller.ts';
import type { RoleRecord } from './round-store.ts';
import type { Verdict } from './authority.ts';

export interface RoundAuthorityDeps {
  roleOf(task: string, round: number, ferret: string): Promise<RoleRecord | undefined>;
  /** The ferret's lead, if it has one (`FerretsApi.get(id).parent`). */
  parentOf(ferret: string): Promise<string | undefined>;
}

export class RoundAuthority {
  constructor(private readonly deps: RoundAuthorityDeps) {}

  async mayReview(caller: LoopCaller, task: string, round: number): Promise<Verdict> {
    if (caller.kind !== 'ferret')
      return {
        allowed: false,
        reason: 'only a reviewer ferret started for this round may send its findings or verdict',
      };
    const role = await this.deps.roleOf(task, round, caller.ferret);
    if (role === undefined || role.role !== 'reviewer')
      return { allowed: false, reason: `you are not a reviewer of ${task} round ${String(round)}` };
    if ((await this.deps.parentOf(caller.ferret)) !== role.lead)
      return { allowed: false, reason: `you are not under the lead that started ${task} round ${String(round)}` };
    return { allowed: true };
  }

}
