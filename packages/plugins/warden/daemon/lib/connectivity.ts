/**
 * "Are we online?" — the one connectivity test Warden runs (design: machine › Case 17).
 *
 * It asks BOTH known provider hosts at once. The FIRST HTTP reply from either is online, at once; both failing at the
 * connection (refused, no such name) is offline; a deadline, an error that is not a connection failure, or one host
 * failing while the other proves nothing is `unknown`, and Warden then acts as it did before this rule. The answer is
 * the last test if it is under {@link TEST_FRESH_MS} old, else ONE test shared by everyone asking at once, bounded at
 * {@link VERDICT_BOUND_MS}; whatever is still in the air when the answer is known is aborted.
 *
 * `offlineNow` is the ONLY thing an act asks, right before it acts. The outage ledger is HISTORY (the daily line's words
 * and the silence floor): it never allows or blocks an act. A test belongs to a GENERATION: once the test has been
 * answered, bounded or the feature disarmed, its generation is over and nothing it still holds can write.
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
  /** What one probe of one host found; it must give up when `signal` aborts. A probe that throws proves nothing. */
  probe(host: string, signal: AbortSignal): Promise<Reach>;
  /** The hosts every test asks, all of them, every time. */
  hosts: readonly string[];
  nowMs(): number;
  /** Calls `action` after `ms`; the returned function cancels it. */
  after(ms: number, action: () => void): () => void;
  store: OutageStore;
  journal(type: string, data: Readonly<Record<string, string | number | boolean>>): void;
  /** Whether the feature is armed: asked at every write, so nothing is written after disarming. */
  armed(): boolean;
}

export class Connectivity {
  private fresh: { readonly at: number; readonly state: Online } | undefined;
  private running: Promise<Online> | undefined;
  private abortRunning: (() => void) | undefined;
  private generation = 0;

  constructor(private readonly ports: ConnectivityPorts) {}

  /** What an act asks right before it acts: is the internet DEFINITELY down? Anything else, unknown included, is no. */
  async offlineNow(): Promise<boolean> {
    return (await this.check()) === 'offline';
  }

  /** The verdict from a test at most 30 s old, else one test. */
  async check(): Promise<Online> {
    const fresh = this.fresh;
    if (fresh !== undefined && this.ports.nowMs() - fresh.at < TEST_FRESH_MS) return fresh.state;
    return await this.test();
  }

  /** The test again, whatever the last one said (the 30 s re-test while an outage is open). Still one test at a time. */
  async retest(): Promise<Online> {
    return await this.test();
  }

  /** Whether the ledger holds an open outage (history only). A store that cannot be read has none. */
  async hasOpenOutage(): Promise<boolean> {
    return openOutage(await this.ports.store.read().catch(() => [])) !== undefined;
  }

  /** When the last outage ended, or nothing. */
  async silenceFloor(): Promise<number | undefined> {
    return silenceFloorOf(await this.ports.store.read().catch(() => []));
  }

  /** The feature is disarming: the test in the air is aborted and its generation is over, so it can never write. */
  retire(): void {
    this.generation += 1;
    this.abortRunning?.();
    this.running = undefined;
    this.fresh = undefined;
  }

  private test(): Promise<Online> {
    if (this.running !== undefined) return this.running;
    const generation = this.generation;
    const live = (): boolean => generation === this.generation && this.ports.armed();
    const aborter = new AbortController();
    const running: Promise<Online> = this.ask(aborter, live).finally(() => {
      if (this.running === running) {
        this.running = undefined;
        this.abortRunning = undefined;
      }
    });
    this.running = running;
    this.abortRunning = () => aborter.abort();
    return running;
  }

  /** One test: the first reply wins; both failed is offline; the bound ends it as unknown. Everything left over is aborted. */
  private ask(aborter: AbortController, live: () => boolean): Promise<Online> {
    const { hosts } = this.ports;
    return new Promise<Online>(resolve => {
      const answers: Reach[] = [];
      let settled = false;
      let cancelBound = (): void => undefined;
      const settle = (state: Online): void => {
        if (settled) return;
        settled = true;
        cancelBound();
        aborter.abort();
        // The ANSWER goes to everyone at once. The cache is set now; the ledger (history only) is written after, by nobody's wait.
        const answer = live() ? state : 'unknown';
        this.remember(state, live);
        void this.ledger(state, live);
        resolve(answer);
      };
      cancelBound = this.ports.after(VERDICT_BOUND_MS, () => {
        // The bound ends this test's generation: a later finish of its probes is of no account.
        if (settled) return;
        this.generation += 1;
        settle('unknown');
      });
      for (const host of hosts)
        void this.ports
          .probe(host, aborter.signal)
          .catch((): Reach => 'unclear')
          .then(answer => {
            if (settled) return;
            answers.push(answer);
            if (answer === 'answered' || answers.length === hosts.length) settle(verdictOf(answers));
          });
    });
  }

  /** The cache, only while this test's generation is alive. */
  private remember(state: Online, live: () => boolean): void {
    if (live()) this.fresh = { at: this.ports.nowMs(), state };
  }

  /**
   * The history, only while this test's generation is alive; the write re-checks inside the store's own chain. NOTHING awaits it: a
   * stalled store holds no caller and no single flight. After {@link VERDICT_BOUND_MS} the write is given up (a late run of its
   * transform changes nothing) and said so.
   */
  private async ledger(state: Online, live: () => boolean): Promise<void> {
    if (!live() || state === 'unknown') return;
    let changed = false;
    let given = false;
    const cancel = this.ports.after(VERDICT_BOUND_MS, () => {
      given = true;
      this.ports.journal('warden.outage_not_stored', { state });
    });
    try {
      await this.ports.store.update(outages => {
        if (given || !live()) return outages;
        const next =
          state === 'offline' ? beginOutage(outages, this.ports.nowMs()) : endOutage(outages, this.ports.nowMs());
        changed = next !== outages;
        return next;
      });
      if (changed) this.ports.journal(state === 'offline' ? 'warden.outage_began' : 'warden.outage_ended', {});
    } catch {
      if (!given) this.ports.journal('warden.outage_not_stored', { state });
    } finally {
      cancel();
    }
  }
}

/**
 * What every Warden act asks first (`late.outage`), INSIDE its serialized section, right before it acts: while the internet is
 * definitely down it skips the act and changes nothing. A ferret's silence is counted from no earlier than the end of the last outage.
 */
export interface OutageGate {
  /** Both hosts definitely failing, by a test at most 30 s old. Anything else (one reply, a timeout, unclear, an unreadable store) is no. */
  offlineNow(): Promise<boolean>;
  /** When the last outage ended (epoch ms), or nothing. */
  silenceFloor(): Promise<number | undefined>;
}
