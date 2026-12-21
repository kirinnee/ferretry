import type { MachineHold } from '@ferretry/kernel/contract';
import type { MachineAgendaPort } from './machine-notices.ts';

export const MACHINE_READING_REF = 'warden:machine-reading';

/** A missing sample is one quiet machine notice, not a fleet-wide admission hold or one ask per ferret. */
export class MachineReadingNotice {
  private raised: boolean | undefined;

  constructor(private readonly notices: MachineAgendaPort) {}

  async sync(hold: MachineHold | undefined): Promise<void> {
    if (hold === undefined) return;
    const missing = hold.reason === 'unknown' || hold.pressureMissing === true;
    if (missing === this.raised) return;
    // A write that fails part-way may still have landed: until it completes, what stands is unknown and both ways are retried.
    this.raised = undefined;
    if (missing) {
      await this.notices.raiseOrUpdate(
        MACHINE_READING_REF,
        {
          title: 'The machine pressure reading is missing',
          subject: 'Warden paused its optional investigations',
          why: 'The machine pressure sampler did not return a usable reading.',
          howToResolve: 'This notice clears automatically when a usable pressure reading returns.',
          notice: true,
        },
        [MACHINE_READING_REF],
      );
    } else {
      await this.notices.resolve(MACHINE_READING_REF, 'The machine pressure reading is available again.');
    }
    this.raised = missing;
  }
}
