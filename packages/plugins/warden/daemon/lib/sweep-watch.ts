/**
 * THE WATCH (design: machine › Case 6): the daemon notices that a sweep has made no progress for two minutes and starts it
 * anew. THE RULE: never two sweeps that act. So the order is fixed: the old run is FENCED first (every port and act it
 * touches refuses from then on), and only when that worked a new sweep starts on a fresh chain. A run that cannot be
 * fenced is never replaced: one plain machine notice says so.
 *
 * The same thing hanging again and again is not helped by trying harder: after three restarts in a row with not one
 * finished sweep in between, the restarts stop, one machine notice says so, and the next try is thirty minutes later.
 */
import type { MachineAgendaPort } from './machine-notices.ts';
import type { Run } from './sweep-fence.ts';

/** No sign of life for this long on the monotonic clock = stuck. */
export const SWEEP_STUCK_MS = 2 * 60_000;

/** Restarts in a row, without a finished sweep between them, before the watch stops. */
export const SWEEP_RESTARTS_IN_A_ROW = 3;

/** How long the watch waits after giving up before it tries once more. */
export const SWEEP_RETRY_AFTER_MS = 30 * 60_000;

export const SWEEP_STUCK_REF = 'warden:sweep-stuck';

export interface SweepWatchPorts {
  stuck(quietMs: number): readonly Run[];
  revoke(runs: readonly Run[]): boolean;
  /** Revoked runs still in the air. */
  waiting(): number;
  finished(): number;
  /** Starts a new sweep on a fresh chain. */
  restart(): void;
  notices: MachineAgendaPort;
  /** Whether the feature is still armed: asked before every act and write, so nothing new happens once disarming starts. */
  armed(): boolean;
  monotonicMs(): number;
  journal(type: string, data: Readonly<Record<string, string | number | boolean>>): void;
}

export class SweepWatch {
  private restarts = 0;
  private finishedSeen = 0;
  private holdUntilMs: number | undefined;
  private noticeUp = false;

  constructor(private readonly ports: SweepWatchPorts) {}

  async look(): Promise<void> {
    const finished = this.ports.finished();
    if (!this.ports.armed()) return;
    if (finished !== this.finishedSeen) {
      // A sweep finished since the last look: the thing that hung is over, and what was said about it is over too.
      this.finishedSeen = finished;
      this.restarts = 0;
      this.holdUntilMs = undefined;
      if (this.noticeUp) await this.settle();
    }
    if (!this.ports.armed()) return;
    const stuck = this.ports.stuck(SWEEP_STUCK_MS);
    if (stuck.length === 0) return;
    const now = this.ports.monotonicMs();
    if (this.holdUntilMs !== undefined && now < this.holdUntilMs) return;
    if (this.restarts >= SWEEP_RESTARTS_IN_A_ROW && this.holdUntilMs === undefined) {
      this.holdUntilMs = now + SWEEP_RETRY_AFTER_MS;
      await this.say('Warden restarted its sweep three times and it hung every time. It will try again in 30 minutes.');
      return;
    }
    // Fenced FIRST: a sweep that cannot be fenced is not replaced, because the old one could still act beside the new one.
    if (!this.ports.armed()) return;
    if (!this.ports.revoke(stuck)) {
      await this.say(
        'Warden’s sweep has stopped making progress and could not be stopped safely, so it was not restarted.',
      );
      return;
    }
    this.holdUntilMs = undefined;
    this.restarts += 1;
    this.ports.journal('warden.sweep_restarted', { restarts: this.restarts, oldRunsWaiting: this.ports.waiting() });
    this.ports.restart();
  }

  private async say(why: string): Promise<void> {
    if (this.noticeUp || !this.ports.armed()) return;
    this.noticeUp = true;
    await this.ports.notices.raiseOrUpdate(
      SWEEP_STUCK_REF,
      {
        title: 'Warden’s sweep is stuck',
        subject: 'Warden’s sweep stopped making progress',
        why: `${why} ${this.ports.waiting()} old run(s) are still waiting beside it.`,
        howToResolve: 'Nothing to answer. This clears by itself when a sweep finishes.',
        notice: true,
      },
      [SWEEP_STUCK_REF],
    );
  }

  private async settle(): Promise<void> {
    this.noticeUp = false;
    await this.ports.notices.resolve(SWEEP_STUCK_REF, 'A sweep finished.');
  }
}
