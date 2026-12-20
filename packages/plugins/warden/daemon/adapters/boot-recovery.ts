import type { AutoResumeDecideInput } from '@ferretry/core-ferrets/contract';
import type { Clock, HookDecision, StatePort } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import { WARDEN_BOOT_RECOVERY, type BootRecoveryRow } from '../../contract/boot-recovery.ts';

/** Whose a ferret is for one boot: Warden's only once its row is confirmed on disk, core's (or still open) until then. */
interface Answer {
  warden: boolean;
  decision: Promise<HookDecision>;
}

const answerKey = (row: Pick<BootRecoveryRow, 'ferret' | 'bootId'>): string => `${row.ferret}@${row.bootId}`;

/** Token matching makes a late write or an old sweep powerless over a newer handoff. */
export class StateBootRecovery {
  /** One answer per ferret and boot. While it is open, or is core's, no sweep acts on that ferret's row, though one may be on disk. */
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
        row => this.answers.get(answerKey(row))?.warden !== false,
      );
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
    if (this.answers.get(answerKey(row))?.warden === true) this.answers.delete(answerKey(row));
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
    const key = answerKey({ ferret: input.ferret, bootId });
    const known = this.answers.get(key);
    if (known !== undefined) return await known.decision;
    const handed = this.hand({
      ferret: input.ferret,
      askedAt: at,
      bootId,
      token: crypto.randomUUID(),
      phase: 'owed',
    });
    const answer: Answer = {
      warden: false,
      decision: handed.then(confirmed => {
        answer.warden = confirmed;
        return confirmed ? { allow: false, reason: 'Warden brings it back in its own time' } : { allow: true };
      }),
    };
    this.answers.set(key, answer);
    return await answer.decision;
  }

  /** Is the ferret's row on disk, confirmed inside two seconds? A write that answers later takes its own row back. */
  private async hand(row: BootRecoveryRow): Promise<boolean> {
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
