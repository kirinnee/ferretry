/**
 * A clean-up pass: the person lets ONE ferret end some kinds of leftover without being asked each time, until a moment the person
 * names. Kept in the daemon's MEMORY only: gone at `until`, on take-back, when the ferret ends and on a restart. It never
 * prolongs itself (using it moves nothing), it is one ferret's (a helper, a fork or a copy does not hold it), and it is checked
 * against the clock on EVERY use as well as by a timer: a pass used one second after `until` is not used.
 *
 * WHAT IT COVERS (the rest always asks):
 * - what ENDED ferrets left behind (`left-over`): yes;
 * - other running ferrets' programs: only with `otherFerrets`; and under that tick the ferrets a PERSON started (no parent) only
 *   when named, each with its own tick, off by default;
 * - the ferret's own lead and its lead's lead: NEVER by a pass, even named (a refusal with a sentence);
 * - the person's own programs and anything unclear: NEVER by a pass; one by one on a card.
 * When only SOME rows are covered, the WHOLE request goes on a card: nothing is ended half.
 *
 * THE LEAD'S PROTECTION NEVER FAILS OPEN. "A person started it" and "unknown" are two answers: an unknown parent, a failed read or a
 * chain longer than {@link MAX_LEADS} makes the pass not cover (it asks), and a pass is not given.
 *
 * ENDING STOPS WHEN THE PASS DOES. {@link PassGrant.holds} is asked SYNCHRONOUSLY right before each signal (the ender's `permit`):
 * a pass taken back, replaced or past its moment between two rows stops the rest, which are left `not-covered`.
 *
 * THE CLOCK. A wall clock set back would prolong a pass, so a second end is kept on a clock that never goes back, and the earlier of
 * the two counts.
 *
 * The moment is an instant the page worked out from the DEVICE's clock and zone: the daemon never works out a midnight.
 */
import {
  CLEAN_UP_PASS_MAX_AHEAD_MS,
  type CleanUpPass,
  type CleanUpPassRefusal,
  type CleanUpPassRequest,
  CleanUpPassRequestSchema,
  type CleanUpPassResult,
} from '../../../contract/index.ts';
import { instantFromEpochMs } from '@ferretry/std';

const SENTENCES: Readonly<Record<CleanUpPassRefusal, string>> = {
  'too-long': 'A pass lasts at most 24 hours. Choose an earlier moment.',
  past: 'That moment has already passed. Choose a later one.',
  'named-without-tick': 'Ferrets can be named only together with the tick for other ferrets. Nothing was changed.',
  'own-lead': "This ferret's own lead, or its lead's lead, can never be ended by a pass. Take it out of the list.",
  'not-running': 'That ferret does not run, so a pass for it would end nothing. Nothing was changed.',
  'lineage-unknown': 'Who started this ferret could not be read, so a pass cannot be given now. Try again.',
  'changed-meanwhile':
    'The pass was taken back, the ferret ended, or another pass was given while this one was being set up. Nothing was given; press again.',
};

const refused = (why: CleanUpPassRefusal): CleanUpPassResult => ({ result: 'refused', why, sentence: SENTENCES[why] });

/** How many leads up the chain are followed: longer is not cut silently, it is "unknown". */
export const MAX_LEADS = 16;

/** Who started a ferret. A person's start and an unreadable one are different answers. */
export type Parent =
  | { readonly kind: 'person' }
  | { readonly kind: 'ferret'; readonly ferret: string }
  | { readonly kind: 'unknown' };

/** What the pass needs to know about the ferrets around it. Every answer is total: a failed read is `unknown`, never `person`. */
export interface PassLineage {
  parentOf(ferret: string): Promise<Parent>;
  /** Whether the ferret exists and runs now; undefined when that could not be read. */
  runs(ferret: string): Promise<boolean | undefined>;
  /** How many other ferrets are running now (the tick says how many it would reach); undefined when the list could not be read. */
  othersRunning(except: string): Promise<number | undefined>;
}

/** The two clocks: the wall clock (may be set back) and one that never goes back. */
export interface PassClock {
  readonly wallMs: () => number;
  readonly monoMs: () => number;
}

/** A row a pass is asked about: whose it is, and which ferret. */
export interface PassRow {
  readonly whose: 'ferret' | 'left-over' | 'person' | 'unclear';
  readonly ferret?: string | undefined;
}

interface Entry {
  readonly ferret: string;
  readonly untilWall: number;
  readonly untilMono: number;
  readonly otherFerrets: boolean;
  readonly named: readonly string[];
  readonly givenAt: number;
  ended: number;
}

/** What a request holds while it ends: asked again, synchronously, before every signal; ends are counted on THIS pass. */
export interface PassGrant {
  readonly holds: () => boolean;
  /** Counts what this request ended on the very pass the grant came from (a replaced pass shows none of it). */
  readonly used: (ended: number) => void;
}

export class CleanUpPasses {
  readonly #entries = new Map<string, Entry>();
  /**
   * One counter per ferret that `remove`, `forget` and every `give` raise. A give sets its pass only when the counter is still ITS
   * own after everything it waited for (the lineage, the Security log line): a take-back, the ferret ending, or a later give in that
   * time means nothing is set. The later press wins.
   */
  readonly #epochs = new Map<string, number>();
  readonly #lineage: PassLineage;
  readonly #clock: PassClock;
  readonly #changed: (ferret: string) => void;

  constructor(lineage: PassLineage, clock: PassClock, changed: (ferret: string) => void) {
    this.#lineage = lineage;
    this.#clock = clock;
    this.#changed = changed;
  }

  /** Over when EITHER clock says so: the wall clock set back never prolongs it. */
  #over(entry: Entry): boolean {
    return this.#clock.wallMs() >= entry.untilWall || this.#clock.monoMs() >= entry.untilMono;
  }

  #live(ferret: string): Entry | undefined {
    const entry = this.#entries.get(ferret);
    if (entry === undefined) return undefined;
    if (this.#over(entry)) {
      this.#entries.delete(ferret);
      this.#changed(ferret);
      return undefined;
    }
    return entry;
  }

  /** The pass now in force for a ferret, or none. One whose moment has come is gone here, whatever the timer did. */
  active(ferret: string): CleanUpPass | undefined {
    const entry = this.#live(ferret);
    return entry === undefined
      ? undefined
      : {
          until: instantFromEpochMs(entry.untilWall),
          otherFerrets: entry.otherFerrets,
          named: [...entry.named],
          givenAt: instantFromEpochMs(entry.givenAt),
          ended: entry.ended,
        };
  }

  #bump(ferret: string): number {
    const next = (this.#epochs.get(ferret) ?? 0) + 1;
    this.#epochs.set(ferret, next);
    return next;
  }

  async view(ferret: string): Promise<{ readonly pass: CleanUpPass | null; readonly othersRunning: number | null }> {
    return { pass: this.active(ferret) ?? null, othersRunning: (await this.#lineage.othersRunning(ferret)) ?? null };
  }

  /** Gives (or replaces) the pass. A replacement never prolongs by itself: the moment is the one asked for, checked as ever. */
  async give(
    ferret: string,
    request: CleanUpPassRequest,
    /** Awaited after every refusal was ruled out and BEFORE the pass takes effect (the Security log line); a throw gives no pass. */
    beforeEffect?: () => Promise<void>,
  ): Promise<CleanUpPassResult> {
    const mine = this.#bump(ferret);
    const parsed = CleanUpPassRequestSchema.parse(request);
    const until = Date.parse(parsed.until);
    if (until <= this.#clock.wallMs()) return refused('past');
    const wall0 = this.#clock.wallMs();
    if (until > wall0 + CLEAN_UP_PASS_MAX_AHEAD_MS) return refused('too-long');
    if (parsed.named.length > 0 && !parsed.otherFerrets) return refused('named-without-tick');
    const runs = await this.#lineage.runs(ferret);
    if (runs === false) return refused('not-running');
    if (runs === undefined) return refused('lineage-unknown');
    const leads = await this.#leadsOf(ferret);
    if (leads === undefined) return refused('lineage-unknown');
    if (parsed.named.some(name => leads.has(name))) return refused('own-lead');
    await beforeEffect?.();
    // Nothing is awaited from here to the set: a take-back, the ferret ending or a later give while this one waited wins.
    if (this.#epochs.get(ferret) !== mine) return refused('changed-meanwhile');
    // The clocks are read AFTER the line was written, so the second end is counted from the moment the pass really starts.
    const wall = this.#clock.wallMs();
    const mono = this.#clock.monoMs();
    if (until <= wall) return refused('past');
    const entry: Entry = {
      ferret,
      untilWall: until,
      // The second end: the same length of time, counted on the clock that never goes back.
      untilMono: mono + (until - wall),
      otherFerrets: parsed.otherFerrets,
      named: [...new Set(parsed.named)],
      givenAt: wall,
      ended: 0,
    };
    this.#entries.set(ferret, entry);
    this.#changed(ferret);
    const pass = this.active(ferret);
    return pass === undefined ? refused('past') : { result: 'given', pass };
  }

  /** Takes the pass back (it only narrows, so anyone who may use fleets may). */
  remove(ferret: string): 'taken-back' | 'none' {
    this.#bump(ferret);
    const had = this.#entries.delete(ferret);
    if (had) this.#changed(ferret);
    return had ? 'taken-back' : 'none';
  }

  /** The ferret ended: its pass ends with it. */
  forget(ferret: string): void {
    this.#bump(ferret);
    if (this.#entries.delete(ferret)) this.#changed(ferret);
  }

  /**
   * Whether the pass covers EVERY row, so that nothing needs asking; the grant it returns is what each signal then asks again.
   * An absent pass, an empty list, a lead or a lineage that cannot be read all cover nothing (it asks).
   */
  async covers(ferret: string, rows: readonly PassRow[]): Promise<PassGrant | undefined> {
    const entry = this.#live(ferret);
    if (entry === undefined || rows.length === 0) return undefined;
    const leads = await this.#leadsOf(ferret);
    if (leads === undefined) return undefined;
    for (const row of rows) {
      if (row.whose === 'left-over') continue;
      if (row.whose !== 'ferret' || row.ferret === undefined || !entry.otherFerrets) return undefined;
      if (leads.has(row.ferret)) return undefined;
      // A ferret a person started stands by name, with its own tick; one a ferret started is covered by the general tick; an
      // unreadable start covers nothing.
      const parent = await this.#lineage.parentOf(row.ferret);
      if (parent.kind === 'unknown') return undefined;
      if (parent.kind === 'person' && !entry.named.includes(row.ferret)) return undefined;
    }
    // The world moved while the lineage was read: the SAME pass, still in time, or nothing.
    if (this.#entries.get(ferret) !== entry || this.#over(entry)) return undefined;
    return {
      holds: () => this.#entries.get(ferret) === entry && !this.#over(entry),
      used: ended => {
        entry.ended += ended;
      },
    };
  }

  /**
   * The ferret's lead and its lead's lead (and so on up): never ended by a pass. `undefined` when the chain cannot be followed to a
   * person's start: an unknown parent, or a chain longer than {@link MAX_LEADS}.
   */
  async leadsOf(ferret: string): Promise<ReadonlySet<string> | undefined> {
    return await this.#leadsOf(ferret);
  }

  async #leadsOf(ferret: string): Promise<ReadonlySet<string> | undefined> {
    const leads = new Set<string>();
    let at = ferret;
    for (let step = 0; step <= MAX_LEADS; step += 1) {
      const parent = await this.#lineage.parentOf(at);
      if (parent.kind === 'unknown') return undefined;
      if (parent.kind === 'person') return leads;
      if (leads.has(parent.ferret) || parent.ferret === ferret) return undefined;
      leads.add(parent.ferret);
      at = parent.ferret;
    }
    return undefined;
  }
}
