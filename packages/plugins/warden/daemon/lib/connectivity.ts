/**
 * "Are we online?" — the one connectivity test Warden runs (design: machine › Case 17).
 *
 * It asks BOTH known provider hosts at once. The FIRST HTTP reply from either is online, at once; both failing at the
 * connection (refused, no such name) is offline; a deadline, an error that is not a connection failure, or one host
 * failing while the other proves nothing is `unknown`, and Warden then acts as it did before this rule. The answer is
 * the last test if it is under {@link TEST_FRESH_MS} old, else ONE test shared by everyone asking at once, bounded at
 * {@link VERDICT_BOUND_MS}; whatever is still in the air when the answer is known is aborted.
 *
 * A network that swallows packets answers nobody: every probe times out (`silent`). One such test proves nothing (one slow
 * provider does the same), so it is `unknown` and stores no outage, BUT an act that is due waits for the second test (it is
 * refused and kept open for the next sweep: a restart half a minute later costs nothing, a wrong one does). The second silent test
 * at least {@link SILENT_CONFIRM_MS} after the first, with no test in between that answered or proved nothing, is `offline`.
 * More than one host has to be asked: with one host no silence can be told from a slow provider.
 *
 * `offlineNow` is the ONLY thing an act asks, right before it acts, and the IN-MEMORY verdict is the only thing the
 * liveness monitor and the nudges read (the verdict, and the end of the last outage the verdict itself saw). The outage
 * ledger is a HISTORY LOG written for the daily line: it is never read to decide anything, so a ledger write that is late,
 * stalled or lost changes no decision. A test belongs to a GENERATION: once the test has been answered, bounded or the
 * feature disarmed, its generation is over and nothing it still holds can write.
 */
import type { Outage } from '../../contract/outages.ts';
import {
  beginOutage,
  endOutage,
  type Online,
  type Reach,
  SILENT_CONFIRM_MS,
  SILENT_LAPSE_MS,
  silenceOf,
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
  private fresh: { readonly at: number; readonly state: Online; readonly silent: boolean } | undefined;
  /** When the first of a run of silent tests was taken (memory only): a second one this long after is the outage. */
  private silentSince: number | undefined;
  /** When the latest silent test was taken: a run of silent tests lapses after {@link SILENT_LAPSE_MS} without one. */
  private silentLast: number | undefined;
  private running: Promise<Online> | undefined;
  private abortRunning: (() => void) | undefined;
  private generation = 0;
  /** The verdict itself saw the network go down, and has not yet seen it come back: the test keeps being run again. */
  private down = false;
  /** When the verdict last saw the network come back after an outage (epoch ms). Memory only, never the ledger. */
  private endedAt: number | undefined;
  /** The latest outage the verdict saw, as ONE value: its start and, once it ended, its end (the same instant as `endedAt`). */
  private cut: { readonly since: number; readonly until?: number } | undefined;

  constructor(private readonly ports: ConnectivityPorts) {}

  /** What an act asks right before it acts: is the internet DEFINITELY down? Anything else, unknown included, is no. */
  async offlineNow(): Promise<boolean> {
    return (await this.check()) === 'offline' || this.heldBySilence();
  }

  /** The same question, asked of a test run after now (`recheck`). */
  async offlineFresh(): Promise<boolean> {
    return (await this.recheck()) === 'offline' || this.heldBySilence();
  }

  /**
   * Whether both hosts were SEEN refused, by the last test, and that test is still fresh: a synchronous read of the shared in-memory
   * verdict. No probe, no write, no waiting. An age under zero (the clock went back) is no age: unknown, so `false`. It never says
   * "online"; `false` only means "not known to be down", and an act that must not run when down asks this right before it acts.
   */
  offlineKnown(): boolean {
    const fresh = this.fresh;
    if (fresh === undefined || (fresh.state !== 'offline' && !fresh.silent)) return false;
    const age = this.ports.nowMs() - fresh.at;
    return age >= 0 && age < TEST_FRESH_MS;
  }

  /** The last test is young and was silent on every host: the act waits for the second test. Synchronous, memory only. */
  private heldBySilence(): boolean {
    const fresh = this.fresh;
    if (fresh === undefined || !fresh.silent) return false;
    const age = this.ports.nowMs() - fresh.at;
    return age >= 0 && age < TEST_FRESH_MS;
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

  /**
   * A test run AFTER this call, whatever the cache says: after something failed whose cause the cache cannot know (a launch that
   * failed one second after the link went). A test already in the air began before the failure, so it is awaited and a new one is
   * run; one began meanwhile by someone else is joined (it too began after).
   */
  async recheck(): Promise<Online> {
    const earlier = this.running;
    if (earlier !== undefined) await earlier.catch((): undefined => undefined);
    return await this.test();
  }

  /** Whether the verdict saw an outage begin and has not yet seen it end (memory, never the ledger): it is what the 30 s re-test follows. */
  inOutage(): boolean {
    return this.down;
  }

  /**
   * The latest outage the verdict saw, start and end TOGETHER: `since` is when the verdict first said offline, `until` the very
   * instant `silenceFloor()` answers (set at the same moment, before any ledger write). The last CLOSED cut stays readable until a
   * new one begins; a disarm clears it. Synchronous, memory only: no probe, no ledger read, so a start of one cut is never read
   * beside the end of another.
   */
  recentCut(): { readonly since: number; readonly until?: number } | undefined {
    return this.cut;
  }

  /**
   * When the verdict last saw an outage END, or nothing (memory, never the ledger): a ferret's silence starts no earlier. Set
   * the instant the online verdict is known, before any ledger write, so no caller can read a floor from before the outage.
   */
  silenceFloor(): Promise<number | undefined> {
    return Promise.resolve(this.endedAt);
  }

  /** The feature is disarming: the test in the air is aborted and its generation is over, so it can never write. */
  retire(): void {
    this.generation += 1;
    this.abortRunning?.();
    this.running = undefined;
    this.fresh = undefined;
    this.silentSince = undefined;
    this.silentLast = undefined;
    this.down = false;
    this.endedAt = undefined;
    this.cut = undefined;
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
      const settle = (state: Online, silent = false): void => {
        if (settled) return;
        settled = true;
        cancelBound();
        aborter.abort();
        // The ANSWER goes to everyone at once. The cache is set now; the ledger (history only) is written after, by nobody's wait.
        const answer = live() ? state : 'unknown';
        this.remember(state, live, silent);
        void this.ledger(state, live);
        resolve(answer);
      };
      cancelBound = this.ports.after(VERDICT_BOUND_MS, () => {
        // The bound ends this test's generation: a later finish of its probes is of no account.
        if (settled) return;
        this.generation += 1;
        this.silentSince = undefined;
        this.silentLast = undefined;
        settle('unknown');
      });
      for (const host of hosts)
        void this.ports
          .probe(host, aborter.signal)
          .catch((): Reach => 'unclear')
          .then(answer => {
            if (settled) return;
            answers.push(answer);
            if (answer === 'answered' || answers.length === hosts.length) {
              const concluded = this.conclude(answers);
              settle(concluded.state, concluded.silent);
            }
          });
    });
  }

  /** What the answers of one test make: the verdict, and whether it is the first silent test of a run (the act waits). */
  private conclude(answers: readonly Reach[]): { readonly state: Online; readonly silent: boolean } {
    const state = verdictOf(answers);
    if (state !== 'unknown' || !silenceOf(answers)) {
      this.silentSince = undefined;
      this.silentLast = undefined;
      return { state, silent: false };
    }
    const now = this.ports.nowMs();
    // A run of silent tests that went quiet (no silent test for five minutes) is over: this one is the first of a new run.
    if (this.silentLast !== undefined && now - this.silentLast > SILENT_LAPSE_MS) this.silentSince = undefined;
    this.silentLast = now;
    this.silentSince ??= now;
    return now - this.silentSince >= SILENT_CONFIRM_MS ? { state: 'offline', silent: false } : { state, silent: true };
  }

  /** The cache, only while this test's generation is alive. */
  private remember(state: Online, live: () => boolean, silent = false): void {
    if (!live()) return;
    const at = this.ports.nowMs();
    this.fresh = { at, state, silent };
    if (state === 'offline') {
      if (!this.down) this.cut = { since: at };
      this.down = true;
    } else if (state === 'online' && this.down) {
      this.down = false;
      this.endedAt = at;
      this.cut = { since: this.cut?.since ?? at, until: at };
    }
  }

  /**
   * The history, only while this test's generation is alive. NOTHING awaits it and nothing reads it back for a decision: a
   * stalled store holds no caller and no single flight. The write has two phases: QUEUED (the store has not yet run `change`)
   * and COMMITTING (it has, so the bytes are going to disk and nothing can recall them). At the bound a queued write is given up
   * (a late run of `change` is dropped by the token) and said so ONCE; a committing one cannot be recalled, so it is not
   * claimed lost: its own end says what it did, once.
   */
  private async ledger(state: Online, live: () => boolean): Promise<void> {
    if (!live() || state === 'unknown') return;
    type Phase = 'queued' | 'committing' | 'given';
    let phase = 'queued' as Phase;
    const at = (wanted: Phase): boolean => phase === wanted;
    let changed = false;
    const cancel = this.ports.after(VERDICT_BOUND_MS, () => {
      if (!at('queued')) return;
      phase = 'given';
      this.ports.journal('warden.outage_not_stored', { state });
    });
    try {
      await this.ports.store.update(outages => {
        // The token is checked HERE, inside the store's own chain, right before the commit.
        if (at('given') || !live()) {
          phase = 'given';
          return outages;
        }
        phase = 'committing';
        const next =
          state === 'offline' ? beginOutage(outages, this.ports.nowMs()) : endOutage(outages, this.ports.nowMs());
        changed = next !== outages;
        return next;
      });
      if (changed && at('committing'))
        this.ports.journal(state === 'offline' ? 'warden.outage_began' : 'warden.outage_ended', {});
    } catch {
      if (!at('given')) this.ports.journal('warden.outage_not_stored', { state });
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
  /** The latest outage the verdict saw, start and end read together (`Connectivity.recentCut`). Synchronous, memory only. */
  recentCut(): { readonly since: number; readonly until?: number } | undefined;
  /** The same verdict read WITHOUT a test: both hosts were seen refused by a test under 30 s old. Synchronous; never probes or writes. */
  offlineKnown(): boolean;
  /** Both hosts definitely failing, by a test at most 30 s old. Anything else (one reply, a timeout, unclear, an unreadable store) is no. */
  offlineNow(): Promise<boolean>;
  /** The same, from a test run after this call: asked after something failed that the cached verdict cannot explain. */
  offlineFresh(): Promise<boolean>;
  /** When the last outage ended (epoch ms), or nothing. */
  silenceFloor(): Promise<number | undefined>;
}
