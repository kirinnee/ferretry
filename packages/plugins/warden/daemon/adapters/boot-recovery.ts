import { type AutoResumeDecideInput, RESUME_LEFT_TO_WARDEN } from '@ferretry/core-ferrets/contract';
import type { Clock, HookDecision, StatePort } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import { WARDEN_BOOT_RECOVERY, type BootRecoveryRow } from '../../contract/boot-recovery.ts';

/** Whose a ferret is while this daemon runs: Warden's only once its row is confirmed on disk, core's (or still open) until then. */
interface Answer {
  warden: boolean;
  decision: Promise<HookDecision>;
}

/** Token matching makes a late write or an old sweep powerless over a newer handoff. */
export class StateBootRecovery {
  /**
   * One answer per ferret: core asks once per daemon start, and the boot cannot change under a running daemon. While it is
   * open, or is core's, no sweep acts on any row of that ferret, whichever boot or process left it.
   */
  private readonly answers = new Map<string, Answer>();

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
      return (await Promise.race([this.read(), deadline])).filter(
        row => this.answers.get(row.ferret)?.warden !== false,
      );
    } finally {
      cancel();
    }
  }

  /** The ferrets asked about at this daemon start: the core's auto-resume brings them back (or the Warden does, in its own time). */
  broughtBack(): ReadonlySet<string> {
    return new Set(this.answers.keys());
  }

  async close(row: BootRecoveryRow): Promise<void> {
    // Forgotten first: a removal that landed and then failed must not leave an answer with no row behind it.
    if (this.answers.get(row.ferret)?.warden === true) this.answers.delete(row.ferret);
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

  /** A start refused at the call because the internet went started nothing: the row goes back from `starting` to `owed`, so the next online sweep revives it. */
  async reopen(row: BootRecoveryRow): Promise<boolean> {
    let changed = false;
    const saved = await this.state.update(WARDEN_BOOT_RECOVERY, current => ({
      format: 1 as const,
      owed: (current?.owed ?? []).map(item => {
        if (item.token !== row.token || item.phase !== 'starting') return item;
        changed = true;
        return { ...item, phase: 'owed' as const };
      }),
    }));
    if (!saved.ok) throw new Error('boot recovery ledger could not be reopened');
    return changed;
  }

  /** No opinion is allow:true. A durable handoff must win within two seconds on the kernel clock. */
  async take(
    input: AutoResumeDecideInput,
    allowed: boolean | Promise<boolean>,
    at: string,
    bootId: string | undefined,
  ): Promise<HookDecision> {
    // Settings that cannot be read are no permission, and their read counts towards the two seconds.
    const may = Promise.resolve(allowed).catch(() => false);
    if (input.ask === 'switch') return { allow: true };
    const known = this.answers.get(input.ferret);
    if (known !== undefined) return await known.decision;
    const handed =
      bootId === undefined || bootId === 'unknown'
        ? Promise.resolve(false)
        : this.hand({ ferret: input.ferret, askedAt: at, bootId, token: crypto.randomUUID(), phase: 'owed' }, may);
    const answer: Answer = {
      warden: false,
      decision: handed.then(confirmed => {
        answer.warden = confirmed;
        return confirmed ? { allow: false, reason: RESUME_LEFT_TO_WARDEN } : { allow: true };
      }),
    };
    this.answers.set(input.ferret, answer);
    return await answer.decision;
  }

  /** Is the ferret's row on disk, confirmed inside two seconds? A write that answers later takes its own row back. */
  private async hand(row: BootRecoveryRow, may: Promise<boolean>): Promise<boolean> {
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
        if (!(await may) || voided) return false;
        const saved = await this.state.update(WARDEN_BOOT_RECOVERY, current => {
          if (voided) return current ?? { format: 1 as const, owed: [] };
          if (current?.owed.some(item => item.ferret === row.ferret && item.bootId === row.bootId)) return current;
          return {
            format: 1 as const,
            owed: [...(current?.owed ?? []).filter(item => item.ferret !== row.ferret), row],
          };
        });
        if (voided) {
          if (saved.ok) await this.close(row);
          return false;
        }
        return saved.ok;
      } catch {
        return false;
      }
    })();
    const accepted = await Promise.race([durable, deadline]);
    cancel();
    return accepted;
  }
}
