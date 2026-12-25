import { type Instant, instantFromEpochMs } from '@ferretry/std';
import {
  type FerretState,
  OVER_SETTLE_MS,
  type OverAsked,
  overQuestionKey,
  overQuestionText,
  type TurnQuestionAsker,
  type TurnQuestionClaim,
  type WaitedAnswer,
  type BackgroundFact,
  type BackgroundReport,
} from '../../../contract/index.ts';
import { freshReport } from './background.ts';
import { claimHolds, decideOver, type AskedFact, type OverFacts, type ScreenFact, type Tri } from './judge.ts';
import { TurnLedger } from './ledger.ts';

/** What the judge reads of a ferret's record. */
export interface OverRecord {
  readonly parent?: string | undefined;
  readonly mode?: 'auto' | 'interactive' | undefined;
  /** Set for a ferret on a linked machine: not this daemon's to judge. */
  readonly machine?: string | undefined;
  readonly state: FerretState;
  readonly stateAt: string;
  readonly launchCount?: number | undefined;
  readonly harness: string;
}

/**
 * Where Mailbox says a handed-over question stands: only `delivered` starts the count of the answering turn, and `at` is the
 * instant Mailbox delivered it (never this daemon's clock at a later look); `refused` means the question was never put (or was
 * given up later); `unavailable` means nobody could be asked.
 */
export interface WakeOutcome {
  readonly state: 'delivered' | 'not-yet' | 'refused' | 'unavailable';
  readonly at?: Instant | undefined;
}

/** Everything the judge reads and does, injected: no clock, no registry and no Mailbox of its own. */
export interface OverPorts {
  nowMs(): number;
  record(ferret: string): OverRecord | undefined;
  /** It declared a wait or long work. */
  declared(ferret: string): boolean;
  /** What its pane shows: an open question, a dialog, a draft, nobody at a ready prompt, or it could not be read. */
  screen(ferret: string): Promise<ScreenFact>;
  /** Whether a message to it is queued, being typed or not yet delivered (Mailbox's `pendingFor`); unavailable = unknown. */
  pending(ferret: string): Promise<Tri>;
  /** Live helpers of its own, any depth; one that cannot be read counts as live (`unknown`). */
  helpers(ferret: string): Tri;
  /** The stored claim of this ferret (`over-asked.json`); `undefined` when there is none or it cannot be read. */
  readAsked(ferret: string): Promise<OverAsked | undefined>;
  /** Writes it; `false` when it could not be written (then nothing is asked). */
  writeAsked(ferret: string, asked: OverAsked): Promise<boolean>;
  /** Hands the question to Mailbox under `key` (a repeat of one key is the same message). */
  wake(ferret: string, key: string, text: string): Promise<WakeOutcome>;
  /**
   * What its harness says runs in the background (`Harness.backgroundWork`), given the word its own end-of-turn report carried
   * (only while it is not old); a harness without the method, or one that throws, is `unknown`.
   */
  background(ferret: string, report: BackgroundReport | undefined): Promise<BackgroundFact>;
  /** The newest text the AGENT said, from its transcript, masked and bounded from the end; `undefined` when unreadable or none. */
  lastWords(ferret: string): Promise<string | undefined>;
  /** Runs `work` on the ferret's own one-at-a-time lane: two waits and the Warden never claim at once. */
  serial<T>(ferret: string, work: () => Promise<T>): Promise<T>;
  /** The binary's own name, from its one source. */
  readonly binary: string;
  /** Whether `caller` may touch `target` (a ferret reaches itself and its helpers). */
  mayTouch(caller: string, target: string): boolean;
}

const iso = (ms: number): Instant => instantFromEpochMs(ms);
const msOf = (instant: string): number => Date.parse(instant);

/**
 * THE OVER-WITHOUT-DONE SERVICE: the poll of a wait renews its lease and gets the word (`waited`), the Warden claims a turn's
 * one question (`claimTurnQuestion`), and the hook reports feed the ledger (`turnEnded`, `turnBegan`). All the deciding is
 * `judge.ts`; this reads the facts fresh, claims before it asks, and writes down what it did.
 */
export class OverService {
  readonly #ledger = new TurnLedger();

  constructor(private readonly ports: OverPorts) {}

  /** A harness reported a turn's end for `ferret` (Claude's `Stop`, Codex's), with Claude's background word when it had one. */
  turnEnded(ferret: string, background?: BackgroundReport): void {
    const record = this.ports.record(ferret);
    if (record !== undefined) this.#ledger.ended(ferret, record.launchCount ?? 0, this.ports.nowMs(), background);
  }

  /** A sign that a turn began (a prompt was submitted): the last background word is old from here. */
  turnBegan(ferret: string): void {
    const record = this.ports.record(ferret);
    if (record !== undefined) this.#ledger.began(ferret, record.launchCount ?? 0, this.ports.nowMs());
  }

  /** Somebody waits for `forSeconds` more; what the judge says now. `undefined` for a ferret not known here. */
  async waited(ferret: string, forSeconds: number, caller?: string): Promise<WaitedAnswer | undefined> {
    if (caller !== undefined && caller !== ferret && !this.ports.mayTouch(caller, ferret)) return undefined;
    if (this.ports.record(ferret) === undefined) return undefined;
    this.#ledger.lease(ferret, this.ports.nowMs(), forSeconds * 1_000);
    return await this.ports.serial(ferret, async () => await this.#look(ferret));
  }

  /** Claims this turn's one question for `by`: `taken` to the first caller only, written down before it is answered. */
  async claimTurnQuestion(ferret: string, by: TurnQuestionAsker): Promise<TurnQuestionClaim> {
    return await this.ports.serial(ferret, async () => (await this.#claim(ferret, by))?.claim ?? 'unknown');
  }

  async #stored(ferret: string, launch: number): Promise<OverAsked | undefined> {
    const stored = await this.ports.readAsked(ferret);
    return stored !== undefined && stored.launch === launch ? stored : undefined;
  }

  async #claim(
    ferret: string,
    by: TurnQuestionAsker,
  ): Promise<{ readonly claim: TurnQuestionClaim; readonly at?: Instant } | undefined> {
    const record = this.ports.record(ferret);
    if (record === undefined) return undefined;
    const launch = record.launchCount ?? 0;
    const held = await this.#stored(ferret, launch);
    if (claimHolds(held === undefined ? undefined : factOf(held), this.#ledger.endsOf(ferret, launch)))
      return { claim: 'held' };
    const at = iso(this.ports.nowMs());
    return (await this.ports.writeAsked(ferret, { by, launch, at })) ? { claim: 'taken', at } : { claim: 'unknown' };
  }

  async #look(ferret: string): Promise<WaitedAnswer | undefined> {
    const record = this.ports.record(ferret);
    if (record === undefined) return undefined;
    const nowMs = this.ports.nowMs();
    const launch = record.launchCount ?? 0;
    // A turn BEGAN when the registry WENT to working (its `stateAt`), never at this look: the registry says idle only 2 to 10 s
    // after the end of a turn, and a look in between must not stamp a begin after that end.
    if (record.state === 'working') this.#ledger.began(ferret, launch, msOf(record.stateAt));
    const stored = await this.#stored(ferret, launch);
    const asked = stored === undefined ? undefined : factOf(stored);
    const step = decideOver(await this.#facts(ferret, record, launch, nowMs, asked));
    if (step.do === 'over') {
      const lastWords = await this.ports.lastWords(ferret);
      return { asked: true, over: { since: iso(step.sinceMs), ...(lastWords === undefined ? {} : { lastWords }) } };
    }
    if (step.do === 'resend' && stored !== undefined) return { asked: await this.#send(ferret, stored), over: null };
    if (step.do === 'ask') {
      const claimed = await this.#claim(ferret, 'over');
      if (claimed?.claim === 'taken' && claimed.at !== undefined)
        return { asked: await this.#send(ferret, { by: 'over', launch, at: claimed.at }, true), over: null };
      return { asked: false, over: null };
    }
    return { asked: step.asked, over: null };
  }

  /**
   * Hands the question over. Once Mailbox says delivered, that instant is written down (the count of the answering turn starts
   * there); once it refuses, that is written down too, and the question is never put again. Whether a question is out.
   */
  async #send(ferret: string, claim: OverAsked, firstWake = false): Promise<boolean> {
    const key = overQuestionKey(ferret, claim.launch, claim.at);
    const outcome = await this.ports.wake(ferret, key, overQuestionText(this.ports.binary));
    if (outcome.state === 'delivered' && claim.deliveredAt === undefined) {
      // The delivery's own instant (never this look's clock). With none: only the hand-over of the FIRST wake of this key (the
      // claim) stands for it; a delivery first learned at a later look with no instant counts no end, and the wait goes on.
      const at = outcome.at === undefined ? (firstWake ? claim.at : undefined) : maxInstant(outcome.at, claim.at);
      if (at !== undefined) await this.ports.writeAsked(ferret, { ...claim, deliveredAt: at });
    }
    if (outcome.state === 'refused' && claim.refusedAt === undefined)
      await this.ports.writeAsked(ferret, { ...claim, refusedAt: iso(this.ports.nowMs()) });
    return outcome.state === 'delivered' || outcome.state === 'not-yet';
  }

  async #facts(
    ferret: string,
    record: OverRecord,
    launch: number,
    nowMs: number,
    asked: AskedFact | undefined,
  ): Promise<OverFacts> {
    const idleMs = record.state === 'idle' ? nowMs - msOf(record.stateAt) : undefined;
    const helper =
      record.parent !== undefined && record.mode === 'auto' && record.machine === undefined && live(record);
    const declared = this.ports.declared(ferret);
    const leased = this.#ledger.leased(ferret, nowMs);
    const base = {
      nowMs,
      leased,
      helper,
      idleMs,
      declared,
      ends: this.#ledger.endsOf(ferret, launch),
      beganAtMs: this.#ledger.lastWord(ferret, launch)?.beganAtMs,
      asked,
    };
    // What costs a read of the pane or the ledgers is read only when every cheap fact already allows a question or an over.
    if (!(leased && helper && idleMs !== undefined && idleMs >= OVER_SETTLE_MS && !declared))
      return { ...base, screen: 'unknown', pending: 'unknown', helpers: 'unknown', background: 'unknown' };
    return {
      ...base,
      screen: await this.ports.screen(ferret),
      pending: await this.ports.pending(ferret),
      helpers: this.ports.helpers(ferret),
      background: await this.ports.background(ferret, freshReport(this.#ledger.lastWord(ferret, launch))),
    };
  }
}

const maxInstant = (a: Instant, b: Instant): Instant => (Date.parse(a) < Date.parse(b) ? b : a);

const live = (record: OverRecord): boolean => record.state === 'working' || record.state === 'idle';

const factOf = (stored: OverAsked): AskedFact => ({
  by: stored.by,
  atMs: msOf(stored.at),
  ...(stored.deliveredAt === undefined ? {} : { deliveredAtMs: msOf(stored.deliveredAt) }),
  ...(stored.refusedAt === undefined ? {} : { refused: true as const }),
});
