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
          title: 'Warden cannot read the machine’s load',
          subject: 'The check of how busy the machine is gave no usable reading.',
          why: 'Warden paused its extra checks until the reading is back. Nothing to do.',
          howToResolve: 'Nothing to answer. This clears by itself when a usable reading returns.',
          notice: true,
        },
        [MACHINE_READING_REF],
      );
    } else {
      await this.notices.resolve(MACHINE_READING_REF, 'The machine’s load can be read again.');
    }
    this.raised = missing;
  }
}
