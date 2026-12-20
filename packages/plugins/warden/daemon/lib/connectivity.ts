/**
 * "Are we online?" — the one connectivity test Warden runs (design: machine › Case 17).
 *
 * It always asks BOTH known provider hosts at once. Any HTTP reply from either is online; both failing at the
 * connection (refused, no such name) is offline; a deadline, an error that is not a connection failure, or one host
 * failing while the other proves nothing is `unknown`, and Warden then acts as it did before this rule. The answer is
 * the last test if it is under {@link TEST_FRESH_MS} old, else ONE test shared by everyone asking at once, and that
 * shared promise is itself bounded at {@link VERDICT_BOUND_MS}.
 *
 * The outage is the span from the first offline test to the first online one. Every change of it is ONE atomic
 * read-modify-write of the store, so a pick-up marking a ferret and a test opening or ending an outage never erase
 * each other, and a restart in the middle keeps it.
 */
import type { Outage } from '../../contract/outages.ts';
import {
  beginOutage,
  endOutage,
  type Online,
  openOutage,
  type Reach,
  silenceFloorOf,
  TEST_FRESH_MS,
  VERDICT_BOUND_MS,
  verdictOf,
} from './outage.ts';

export type { Online } from './outage.ts';

export interface OutageStore {
  read(): Promise<readonly Outage[]>;
  /** One atomic read-modify-write. Returning the very array it was given declines: nothing is written. */
  update(change: (outages: readonly Outage[]) => readonly Outage[]): Promise<readonly Outage[]>;
}

export interface ConnectivityPorts {
  /** What one probe of one host found. A probe that throws proves nothing. */
  probe(host: string): Promise<Reach>;
  /** The hosts every test asks, all of them, every time. */
  hosts: readonly string[];
  nowMs(): number;
  /** Calls `action` after `ms`; the returned function cancels it. */
  after(ms: number, action: () => void): () => void;
  store: OutageStore;
  journal(type: string, data: Readonly<Record<string, string | number | boolean>>): void;
}

export class Connectivity {
  private fresh: { readonly at: number; readonly state: Online } | undefined;
  private running: Promise<Online> | undefined;

  constructor(private readonly ports: ConnectivityPorts) {}

  /** The verdict from a test at most 30 s old, else one test. */
  async check(): Promise<Online> {
    const fresh = this.fresh;
    if (fresh !== undefined && this.ports.nowMs() - fresh.at < TEST_FRESH_MS) return fresh.state;
    return await this.test();
  }

  /** The test again, whatever the last one said (the 30 s re-test while offline). Still one test at a time. */
  async retest(): Promise<Online> {
    return await this.test();
  }

  /** Whether an outage is open now, from what is stored. A store that cannot be read is not an outage. */
  async isOffline(): Promise<boolean> {
    return openOutage(await this.ports.store.read().catch(() => [])) !== undefined;
  }

  /** When the last outage ended, or nothing. */
  async silenceFloor(): Promise<number | undefined> {
    return silenceFloorOf(await this.ports.store.read().catch(() => []));
  }

  private test(): Promise<Online> {
    this.running ??= this.bounded().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  /** The test, or `unknown` once {@link VERDICT_BOUND_MS} has gone: a late finish then writes nothing. */
  private bounded(): Promise<Online> {
    const expired = { value: false };
    let cancel = (): void => undefined;
    const late = new Promise<Online>(resolve => {
      cancel = this.ports.after(VERDICT_BOUND_MS, () => {
        expired.value = true;
        resolve('unknown');
      });
    });
    return Promise.race([this.run(expired), late]).finally(cancel);
  }

  private async run(expired: { readonly value: boolean }): Promise<Online> {
    const answers = await Promise.all(
      this.ports.hosts.map(async host => await this.ports.probe(host).catch((): Reach => 'unclear')),
    );
    const state = verdictOf(answers);
    if (expired.value) return 'unknown';
    this.fresh = { at: this.ports.nowMs(), state };
    if (state === 'unknown') return state;
    let changed = false;
    try {
      await this.ports.store.update(outages => {
        const next =
          state === 'offline' ? beginOutage(outages, this.ports.nowMs()) : endOutage(outages, this.ports.nowMs());
        changed = next !== outages;
        return next;
      });
      if (changed) this.ports.journal(state === 'offline' ? 'warden.outage_began' : 'warden.outage_ended', {});
    } catch {
      this.ports.journal('warden.outage_not_stored', { state });
    }
    return state;
  }
}

/**
 * What every Warden pass that could act asks first (`late.outage`): while an outage is open the pass skips its tick and
 * leaves everything as it was, and a ferret's silence is counted from no earlier than the end of the last outage.
 */
export interface OutageGate {
  /** Whether an outage is open now. Unknown (the ledger cannot be read) is no. */
  offline(): Promise<boolean>;
  /** When the last outage ended (epoch ms), or nothing. */
  silenceFloor(): Promise<number | undefined>;
}
