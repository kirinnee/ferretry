import type { MachineHold } from '@ferretry/kernel/contract';
import type { MachineAgendaPort } from './machine-notices.ts';
import { inLine, type LineFerret } from './start-line-facts.ts';

export const START_LINE_REF = 'warden:start-line';
/** How long the line may stand still while there is room before it is called broken (it starts one every few seconds). */
export const START_LINE_STILL_MS = 10 * 60_000;
/** Looks further apart than this were not taken: the computer slept, or its clock was set. That time counts for nothing. */
const LOOK_GAP_MS = 2 * 60_000;

export interface StartLineNoticePorts {
  readonly notices: MachineAgendaPort;
  /** Whether the Warden is on. Asked in the step right before a raise. */
  readonly armed: () => Promise<boolean>;
  readonly nowMs: () => number;
}

/** Those of the line that could start now: with no lead, or with one that is up. The others wait for their lead, not for the line. */
const couldStart = (ferrets: readonly LineFerret[]): ReadonlySet<string> => {
  const up = new Set(ferrets.filter(({ state }) => state !== 'stopped').map(({ id }) => id));
  return new Set(
    inLine(ferrets)
      .filter(({ parent }) => parent === undefined || up.has(parent))
      .map(({ id }) => id),
  );
};

/**
 * The computer has room, ferrets wait in the line of starts, and none of them starts for ten minutes: the line itself is broken, and
 * ONE notice says so. It goes away by itself once one starts or none waits. A full computer, a load that cannot be read and a list
 * that cannot be read prove nothing: the ten minutes begin anew, and a notice that stands is left as it is. So is one that stands from
 * before a restart, until the line is seen to move.
 */
export class StartLineNotice {
  private raised: boolean | undefined;
  private waiting: ReadonlySet<string> = new Set();
  private since: number | undefined;
  private lastLook: number | undefined;

  constructor(private readonly ports: StartLineNoticePorts) {}

  async sync(hold: MachineHold | undefined, ferrets: readonly LineFerret[] | undefined): Promise<void> {
    const now = this.ports.nowMs();
    const slept = this.lastLook !== undefined && (now < this.lastLook || now - this.lastLook > LOOK_GAP_MS);
    this.lastLook = now;
    if (ferrets === undefined) {
      this.since = undefined;
      return;
    }
    const waiting = couldStart(ferrets);
    const oneLeft = [...this.waiting].some(id => !waiting.has(id));
    this.waiting = waiting;
    if (waiting.size === 0 || oneLeft) {
      this.since = undefined;
      return await this.moves();
    }
    if (hold === undefined || hold.holdStarts || slept) {
      this.since = undefined;
      return;
    }
    this.since ??= now;
    if (now - this.since >= START_LINE_STILL_MS) await this.standsStill();
  }

  private async moves(): Promise<void> {
    if (this.raised === false) return;
    this.raised = undefined;
    await this.ports.notices.resolve(START_LINE_REF, 'Ferrets start again.');
    this.raised = false;
  }

  private async standsStill(): Promise<void> {
    if (this.raised === true || !(await this.ports.armed())) return;
    // A write that fails part-way may still have landed: until it completes, what stands is unknown and both ways are tried again.
    this.raised = undefined;
    await this.ports.notices.raiseOrUpdate(
      START_LINE_REF,
      {
        title: 'Ferrets that wait to start do not start',
        subject: 'This computer has room, ferrets wait to start, and none has started for 10 minutes.',
        why: 'The line of waiting starts stands still. It should start one every few seconds while there is room.',
        howToResolve:
          'Restart Ferretry on this computer: the ferrets that wait keep their place. This closes by itself once one starts.',
        notice: true,
        needsOwner: true,
      },
      [START_LINE_REF],
    );
    this.raised = true;
  }
}
