import type { MachineHold, MachineStrain } from '@ferretry/kernel/contract';

/**
 * WHEN the busy computer holds the Warden's optional work (`machineHold().shedOptional` for the reason `load`), for the Warden page to say so:
 * that it waits, for what, and since when. It only remembers a start; nothing is raised, no agenda item is made and no push is sent, and
 * the line goes by itself the moment the hold is gone.
 *
 * The reason is `load` while the load average is over its line, `stall` when only a pressure stall (CPU, memory or disk reads) closes it.
 * A hold that ends and comes back inside {@link LOAD_WAIT_SAME_EPISODE_MS} is the same wait (its `since` stays): a reading that hovers
 * must not restart the clock the page shows. The hour is only said when THIS daemon saw the computer calm before it saw it busy: a
 * daemon that starts into a busy computer does not know when the busy time began, and says nothing rather than a wrong hour.
 */
export const LOAD_WAIT_SAME_EPISODE_MS = 2 * 60_000;

type LoadWaitReason = 'load' | 'stall';

export interface LoadWait {
  /** When the wait began, in epoch milliseconds; absent when this daemon came into it and cannot know. */
  readonly since?: number;
  readonly reason: LoadWaitReason;
  /** Only the processor is busy (`machineHold().cpuOnly`): crashed ferrets still restart, one at a time. */
  readonly cpuOnly?: true;
}

export class LoadWaitTracker {
  private since: number | undefined;
  private lastBusyAt: number | undefined;
  /** This daemon has seen the computer calm, so a busy look after it began a wait it knows the start of. */
  private seenCalm = false;
  private current: LoadWait | undefined;

  /** One look at the machine's hold. A missing hold (a host without metrics) says nothing and changes nothing. */
  sync(hold: MachineHold | undefined, strain: MachineStrain | undefined, nowMs: number): void {
    if (hold === undefined) return;
    if (hold.shedOptional && hold.reason === 'load') {
      const newEpisode = this.lastBusyAt === undefined || nowMs - this.lastBusyAt > LOAD_WAIT_SAME_EPISODE_MS;
      if (newEpisode) this.since = this.seenCalm ? nowMs : undefined;
      this.lastBusyAt = nowMs;
      this.current = {
        ...(this.since === undefined ? {} : { since: this.since }),
        reason: strain?.load === undefined ? 'stall' : 'load',
        ...(hold.cpuOnly === true ? { cpuOnly: true as const } : {}),
      };
      return;
    }
    this.seenCalm = true;
    this.current = undefined;
  }

  /** The wait as of the last look, or nothing. */
  read(): LoadWait | undefined {
    return this.current;
  }
}
