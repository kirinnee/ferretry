/**
 * The one pick-up after an outage (design: machine › Case 17): every ferret the outage cut gets ONE "continue", a few at
 * a time, through the ordinary Warden nudge path, never twice for the same outage (also after a restart).
 *
 * Each word goes under a stable send id (`outage-<outage>-<ferret>`): Mailbox keeps one message per id across daemon
 * runs, so a daemon that stops between the send and the mark sends the same id again on its next tick and Mailbox says
 * the same one message. The mark is written AFTER the send, as one atomic update of the ledger. A ferret that could not
 * be told yet (a person holds the screen, the send was refused, the owner has nudging off) is simply tried again on the
 * next tick, until {@link PICKUP_WINDOW_MS} after the outage ended; then the ordinary ladder is all it has.
 */
import type { Outage } from '../../contract/outages.ts';
import type { OutageStore } from './connectivity.ts';
import {
  markPickedUp,
  PICKUP_BATCH,
  PICKUP_WINDOW_MS,
  type PickupCandidate,
  pickupOrder,
  pickupSendId,
} from './outage.ts';

export const PICKUP_WORD = 'continue';

/** What delivery found: it went, it is no longer owed (the ferret changed under it), or it could not be done now. */
export type PickupDelivery = 'sent' | 'not-owed' | 'later';

export interface PickupPorts {
  readonly outages: OutageStore;
  /** Every ferret with what proves it was cut by `outage`; a ferret that cannot be read is left out. */
  candidates(outage: Outage): Promise<readonly PickupCandidate[]>;
  /**
   * Sends `PICKUP_WORD` to one ferret under `sendId`, judging everything again at this moment: the owner's switches, the
   * ferret's lifecycle and whether a person holds it. It never throws; it says what it found.
   */
  deliver(ferret: string, sendId: string, outage: Outage): Promise<PickupDelivery>;
  /** Whether the feature is still armed: asked after every await. */
  armed(): boolean;
  nowMs(): number;
  journal(type: string, data: Readonly<Record<string, string | number | boolean>>): void;
}

export class OutagePickup {
  private running = false;

  constructor(private readonly ports: PickupPorts) {}

  /** The newest ended outage still inside the window, or nothing. */
  private recent(outages: readonly Outage[]): Outage | undefined {
    const ended = outages.findLast(o => o.until !== undefined);
    return ended?.until !== undefined && this.ports.nowMs() - ended.until <= PICKUP_WINDOW_MS ? ended : undefined;
  }

  /** One batch. Answers how many ferrets were settled. A second call while one runs does nothing. */
  async batch(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      const outage = this.recent(await this.ports.outages.read());
      if (outage === undefined || !this.ports.armed()) return 0;
      const candidates = await this.ports.candidates(outage);
      if (!this.ports.armed()) return 0;
      let settled = 0;
      for (const ferret of pickupOrder(outage, candidates)) {
        if (settled >= PICKUP_BATCH || !this.ports.armed()) break;
        const delivery = await this.ports.deliver(ferret, pickupSendId(outage, ferret), outage);
        if (delivery === 'later') {
          this.ports.journal('warden.pickup_later', { ferret });
          continue;
        }
        await this.ports.outages.update(outages => markPickedUp(outages, outage.since, ferret));
        settled += 1;
      }
      return settled;
    } catch {
      this.ports.journal('warden.pickup_unreadable', {});
      return 0;
    } finally {
      this.running = false;
    }
  }
}
