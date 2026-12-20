import type { AutoResumeDecideInput } from '@ferretry/core-ferrets/contract';
import type { Clock, HookDecision, StatePort } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import { WARDEN_BOOT_RECOVERY, type BootRecoveryRow } from '../../contract/boot-recovery.ts';

/** Token matching makes a late write or an old sweep powerless over a newer handoff. */
export class StateBootRecovery {
  /** Handoffs of this process whose write has not answered, or was refused: no sweep may act on one, though its row may be on disk. */
  private readonly unconfirmed = new Set<string>();

  constructor(
    private readonly state: StatePort,
    private readonly clock: Pick<Clock, 'after'>,
  ) {}

  private async read(): Promise<readonly BootRecoveryRow[]> {
    const read = await this.state.read(WARDEN_BOOT_RECOVERY);
    if (!read.ok) throw new Error('boot recovery ledger could not be read');
    return read.value?.owed ?? [];
  }

  async owed(): Promise<readonly BootRecoveryRow[]> {
    let cancel = (): void => {};
    const deadline = new Promise<never>((_, reject) => {
      cancel = this.clock.after(milliseconds(2000), () => reject(new Error('boot recovery ledger read timed out')));
    });
    try {
      return (await Promise.race([this.read(), deadline])).filter(row => !this.unconfirmed.has(row.token));
    } finally {
      cancel();
    }
  }

  async close(row: BootRecoveryRow): Promise<void> {
    const saved = await this.state.update(WARDEN_BOOT_RECOVERY, current => ({
      format: 1 as const,
      owed: (current?.owed ?? []).filter(item => item.token !== row.token),
    }));
    if (!saved.ok) throw new Error('boot recovery ledger could not be closed');
  }

  async change(
    row: BootRecoveryRow,
    phase: BootRecoveryRow['phase'],
    word?: BootRecoveryRow['word'],
  ): Promise<boolean> {
    let changed = false;
    const saved = await this.state.update(WARDEN_BOOT_RECOVERY, current => ({
      format: 1 as const,
      owed: (current?.owed ?? []).map(item => {
        if (
          item.token !== row.token ||
          item.phase === 'telling' ||
          phase === 'owed' ||
          (phase === 'starting' && item.phase !== 'owed')
        )
          return item;
        changed = true;
        return { ...item, phase, ...(word === undefined ? {} : { word }) };
      }),
    }));
    if (!saved.ok) throw new Error('boot recovery ledger could not be changed');
    return changed;
  }

  /** No opinion is allow:true. A durable handoff must win within two seconds on the kernel clock. */
  async take(
    input: AutoResumeDecideInput,
    allowed: boolean,
    at: string,
    bootId: string | undefined,
  ): Promise<HookDecision> {
    if (input.ask === 'switch' || !allowed || bootId === undefined || bootId === 'unknown') return { allow: true };
    const row: BootRecoveryRow = {
      ferret: input.ferret,
      askedAt: at,
      bootId,
      token: crypto.randomUUID(),
      phase: 'owed',
    };
    this.unconfirmed.add(row.token);
    let voided = false;
    let cancel = (): void => {};
    const deadline = new Promise<false>(resolve => {
      cancel = this.clock.after(milliseconds(2000), () => {
        voided = true;
        resolve(false);
      });
    });
    const durable = (async () => {
      try {
        const saved = await this.state.update(WARDEN_BOOT_RECOVERY, current => {
          if (voided) return current ?? { format: 1 as const, owed: [] };
          if (current?.owed.some(item => item.ferret === row.ferret && item.bootId === bootId)) return current;
          return {
            format: 1 as const,
            owed: [...(current?.owed ?? []).filter(item => item.ferret !== row.ferret), row],
          };
        });
        if (voided) {
          if (saved.ok) await this.close(row);
          return false;
        }
        if (!saved.ok) return false;
        this.unconfirmed.delete(row.token);
        return true;
      } catch {
        return false;
      }
    })();
    const accepted = await Promise.race([durable, deadline]);
    cancel();
    return accepted ? { allow: false, reason: 'Warden brings it back in its own time' } : { allow: true };
  }
}
