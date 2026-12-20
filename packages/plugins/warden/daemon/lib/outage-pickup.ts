/**
 * The one pick-up after an outage (design: machine › Case 17): every ferret the outage cut gets ONE "continue", leads
 * first, a few at a time, never into a screen a person holds, never twice for the same outage (also after a restart).
 *
 * A ferret is marked BEFORE its word is sent: a daemon that stops between the two loses one "continue" (the ordinary
 * ladder still finds the ferret), it never sends a second.
 */
import type { Outage } from '../../contract/outages.ts';
import type { OutageStore } from './connectivity.ts';
import { markPickedUp, PICKUP_BATCH, type PickupCandidate, pickupOrder } from './outage.ts';

/** How long after an outage ended a ferret may still be picked up (the ordinary ladder takes over after that). */
export const PICKUP_WINDOW_MS = 30 * 60_000;

export const PICKUP_WORD = 'continue';

export interface PickupPorts {
  readonly outages: OutageStore;
  /** Every live ferret with what proves it was cut; a ferret that cannot be read is left out. */
  candidates(): Promise<readonly PickupCandidate[]>;
  /** Why a person holds this ferret (or that it could not be checked); `undefined` = nobody does. */
  held(ferret: string): Promise<string | undefined>;
  nudge(ferret: string, message: string): Promise<void>;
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

  /** One batch. Answers how many ferrets were told. A second call while one runs does nothing. */
  async batch(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      const outages = await this.ports.outages.read();
      const outage = this.recent(outages);
      if (outage === undefined) return 0;
      const owed = pickupOrder(outage, await this.ports.candidates());
      let told = 0;
      for (const ferret of owed) {
        if (told >= PICKUP_BATCH) break;
        const held = await this.ports.held(ferret);
        if (held !== undefined) {
          this.ports.journal('warden.pickup_held', { ferret });
          continue;
        }
        // Marked first, from what is stored NOW: a write that fails sends nothing.
        await this.ports.outages.write(markPickedUp(await this.ports.outages.read(), outage.since, [ferret]));
        told += 1;
        await this.ports.nudge(ferret, PICKUP_WORD).catch(() => this.ports.journal('warden.pickup_failed', { ferret }));
      }
      return told;
    } catch {
      this.ports.journal('warden.pickup_unreadable', {});
      return 0;
    } finally {
      this.running = false;
    }
  }
}
