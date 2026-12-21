/**
 * WHO MAY SPEAK IN A ROUND (E9). Only a reviewer ferret that the engine started FOR THAT ROUND: a role row says so (the engine
 * writes it when it starts the ferret, with the lead it started it under), and the ferret's live lead must still be that lead
 * (lineage, so a ferret that merely knows a task id, or a role row's id reused by another ferret, never passes). The owner and any
 * other ferret are refused: a round's verdicts are evidence the judge reads, and the person who wants to change one rules on it
 * (`fy round rule`), they do not add a reviewer's voice.
 */
import type { LoopCaller } from './caller.ts';
import { VERIFY_PREFIX, isVerifySlot } from './rounds/verify.ts';
import type { RoleRecord } from './round-store.ts';
import type { Verdict } from './authority.ts';

export interface RoundAuthorityDeps {
  roleOf(task: string, round: number, ferret: string): Promise<RoleRecord | undefined>;
  /** The ferret's lead, if it has one (`FerretsApi.get(id).parent`). */
  parentOf(ferret: string): Promise<string | undefined>;
  /** The issue a finding of the task is about. */
  issueOf(task: string, finding: string): Promise<string | undefined>;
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

  /**
   * THE DESIGN REVIEWER (step back after round 3) may send ONE design answer, and nothing else: its role row says so (the engine
   * wrote it when it started the ferret) and the ferret's live lead must still be that lead. Never a finding or a verdict.
   */
  async mayDesign(caller: LoopCaller, task: string, round: number): Promise<Verdict> {
    if (caller.kind !== 'ferret')
      return { allowed: false, reason: 'only the design reviewer started for this round may send its design answer' };
    const role = await this.deps.roleOf(task, round, caller.ferret);
    if (role === undefined || role.role !== 'design-reviewer')
      return { allowed: false, reason: `you are not the design reviewer of ${task} round ${String(round)}` };
    if ((await this.deps.parentOf(caller.ferret)) !== role.lead)
      return { allowed: false, reason: `you are not under the lead that started ${task} round ${String(round)}` };
    return { allowed: true };
  }

  /**
   * A VERIFIER (E11) may send findings, and only on the issue of the finding it was started to verify (its seat is
   * `verify:<finding id>`); never a verdict. Same lineage check as a reviewer's.
   */
  async mayVerify(
    caller: LoopCaller,
    task: string,
    round: number,
  ): Promise<{ readonly allowed: true; readonly issue: string } | { readonly allowed: false }> {
    if (caller.kind !== 'ferret') return { allowed: false };
    const role = await this.deps.roleOf(task, round, caller.ferret);
    if (role === undefined || role.role !== 'verifier' || !isVerifySlot(role.slot ?? '')) return { allowed: false };
    if ((await this.deps.parentOf(caller.ferret)) !== role.lead) return { allowed: false };
    const issue = await this.deps.issueOf(task, (role.slot ?? '').slice(VERIFY_PREFIX.length));
    return issue === undefined ? { allowed: false } : { allowed: true, issue };
  }
}
