import type { Clock } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import { TICK_MS, UNIT_MS } from '../../../contract/index.ts';
import { SECOND } from './samples.ts';

/**
 * THE PAUSE, LOOKED AT ON TIME. The rule is unchanged (`doneSamples` of arrived quiet ends a turn); only WHEN it is looked at moves:
 * with less than one tick of it left, ONE check is set for when it will have passed, so a turn is not finished up to a whole tick late.
 * Voice that comes back (or a stop) cancels it; a check that finds the pause not yet passed arms the next one the same way.
 */
export class PauseWatch {
  private cancel: (() => void) | undefined;

  constructor(
    private readonly clock: Pick<Clock, 'after'>,
    private readonly check: () => void,
    cancels: (() => void)[],
  ) {
    cancels.push(() => this.stop()); // the stream ending cancels a check still waiting
  }

  /** `left`: samples of quiet still to come before the pause has passed; `off`: nothing is waiting on a pause (a mute, a dictation). */
  watch(left: number, off: boolean): void {
    if (off || left <= 0 || left >= (TICK_MS / 1000) * SECOND) {
      this.stop();
      return;
    }
    if (this.cancel !== undefined) return;
    this.cancel = this.clock.after(milliseconds((left / SECOND) * 1000 + UNIT_MS), () => {
      this.cancel = undefined;
      this.check();
    });
  }

  stop(): void {
    this.cancel?.();
    this.cancel = undefined;
  }
}
