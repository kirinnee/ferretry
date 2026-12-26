import type { Outage } from '../../contract/outages.ts';
import type { MachineAgendaPort, MachineRaise } from './machine-notices.ts';
import { openOutage } from './outage.ts';
import { pacificOf } from './time.ts';

/** An outage must last this long before the owner hears of it: a short one is nothing, the ferrets wait it out. */
export const OUTAGE_NOTICE_AFTER_MS = 30 * 60_000;
/** The item's own key: ONE for the whole computer, the outage being its member. */
export const OUTAGE_NOTICE_REF = 'warden:outage';

export interface OutageNoticePorts {
  readonly notices: MachineAgendaPort;
  /** The outages ledger (`outages.json`): the open one has no `until`, and survives a restart. Throws when it cannot be read. */
  readonly outages: () => Promise<readonly Outage[]>;
  /** Whether THIS process has itself seen the connection go down and not come back (`Connectivity.inOutage`): memory only. */
  readonly seenDown: () => boolean;
  /** One connection test (the verdict at most 30 s old, else a probe): what a process does that starts with an open ledger. */
  readonly test: () => Promise<void>;
  /** How many ferrets are open on this computer (alive, at rest or not). Throws when the fleet cannot be read. */
  readonly waiting: () => Promise<number>;
  /** Whether the Warden is on. Asked in the step right before a raise. */
  readonly armed: () => Promise<boolean>;
  readonly nowMs: () => number;
}

const wordsOf = (since: number, waiting: number): MachineRaise => ({
  title: 'No provider answers',
  subject: `Neither api.anthropic.com nor api.openai.com has answered since ${pacificOf(since)}.`,
  why:
    waiting === 0
      ? 'Ferretry holds its automatic starts and nudges while the internet or both providers are down.'
      : `Ferretry holds its automatic starts and nudges while the internet or both providers are down: ${String(waiting)} ${waiting === 1 ? 'ferret is' : 'ferrets are'} open on this computer.`,
  howToResolve: 'Nothing to do: they go on by themselves when it is over. This notice closes by itself.',
  notice: true,
});

/**
 * ONE quiet item for the whole computer while an outage LASTS: raised once the connectivity verdict has been offline for
 * {@link OUTAGE_NOTICE_AFTER_MS}, closed by itself when the outage is over. No new stored shape: the open instant is the
 * ledger's (`outages.json`, which a restart keeps and only an online verdict ends), the item's key is the outage's `since` as
 * its one member, so a restart in the middle finds the same item and says nothing more, and an item the owner closed for this
 * outage is not raised again for it. It never probes and tells no lead.
 * A failed write is tried again at the next look.
 */
export class OutageNotice {
  private tail: Promise<unknown> = Promise.resolve();
  /** The outage (its `since`) the item was last raised for since this daemon started: its words are written once per outage and start. */
  private raised: number | undefined;
  /** Whether an item left by an earlier process was closed at the first look that found no outage on. */
  private settled = false;

  constructor(private readonly ports: OutageNoticePorts) {}

  look(): Promise<void> {
    const next = this.tail.catch(() => undefined).then(() => this.once());
    this.tail = next;
    return next;
  }

  private async once(): Promise<void> {
    const { notices, nowMs } = this.ports;
    const cut = openOutage(await this.ports.outages());
    if (cut !== undefined) {
      if (nowMs() - cut.since < OUTAGE_NOTICE_AFTER_MS || this.raised === cut.since) return;
      // A ledger that was left open by an earlier process proves nothing about NOW: this process tests the connection itself, and
      // speaks only when it has seen the outage with its own test. An unknown answer neither raises nor closes.
      if (!this.ports.seenDown()) await this.ports.test();
      if (!this.ports.seenDown()) return;
      if (!(await this.ports.armed())) return;
      const waiting = await this.ports.waiting();
      await notices.raiseOrUpdate(OUTAGE_NOTICE_REF, wordsOf(cut.since, waiting), [`outage:${String(cut.since)}`]);
      this.raised = cut.since;
      this.settled = false;
      return;
    }
    // No outage on: an item this process raised, or one a process before it left, is closed once.
    if (this.settled) return;
    await notices.resolve(OUTAGE_NOTICE_REF, 'The outage is over.');
    this.raised = undefined;
    this.settled = true;
  }
}
