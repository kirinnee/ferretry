import type { AutoResumeDecideInput } from '@ferretry/core-ferrets/contract';
import type { HookDecision, StatePort } from '@ferretry/kernel/contract';
import { WARDEN_BOOT_RECOVERY, type BootRecoveryRow } from '../../contract/boot-recovery.ts';

/** An independent file: sweep snapshots cannot overwrite obligations received while a sweep is running. */
export class StateBootRecovery {
  constructor(private readonly state: StatePort) {}

  async owed(): Promise<readonly BootRecoveryRow[]> {
    const read = await this.state.read(WARDEN_BOOT_RECOVERY);
    if (!read.ok) throw new Error('boot recovery ledger could not be read');
    return read.value?.owed ?? [];
  }

  async close(ferret: string): Promise<void> {
    const saved = await this.state.update(WARDEN_BOOT_RECOVERY, current => ({
      format: 1 as const,
      owed: (current?.owed ?? []).filter(row => row.ferret !== ferret),
    }));
    if (!saved.ok) throw new Error('boot recovery ledger could not be closed');
  }

  /** No opinion means allow:true, NOT undefined (which the kernel treats as an unanswered refusal).
   * This high priority taker can say no before Runtimes: core preserves the taker's own no. On a switch ask
   * it always passes through, so only Runtimes' own yes can switch the core pass on.
   * The caller lends cached settings/boot identity; the only IO in the hook is this durable update.
   */
  async take(
    input: AutoResumeDecideInput,
    allowed: boolean,
    at: string,
    bootId: string | undefined,
  ): Promise<HookDecision> {
    if (input.ask === 'switch' || !allowed || bootId === undefined || bootId === 'unknown') return { allow: true };
    try {
      const saved = await this.state.update(WARDEN_BOOT_RECOVERY, current => ({
        format: 1 as const,
        owed: [
          ...(current?.owed ?? []).filter(row => row.ferret !== input.ferret),
          { ferret: input.ferret, askedAt: at, bootId },
        ],
      }));
      if (saved.ok) return { allow: false, reason: 'Warden brings it back in its own time' };
    } catch {
      // No durable handoff: core retains ownership.
    }
    return { allow: true };
  }
}
