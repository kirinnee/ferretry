/**
 * A DAY LIMIT AND A COST NOBODY KNOWS (docs/board.md "A cost nobody knows"). While a ferret of today has no known price, a limit the owner
 * set cannot be checked, so the board starts nothing more BY ITSELF and asks once. Their "Go on for today" holds until the day ends, also
 * for a ferret found later that day; the item is where it is kept, so a restart neither asks again nor forgets it. What they start themselves
 * never comes past here.
 */
import type { NoPriceToday } from '../../../contract/index.ts';
import type { ItemApplied } from './no-review-service.ts';
import type { WorkPlanReport } from './planner.ts';

export const GO_ON = 'go-on';
export const WAIT = 'wait';

/** The entry of a day's item: `day-limit:<YYYY-MM-DD>:n<k>`, the k-th question of that day (the ones before it were taken back). */
export const DAY_LIMIT = 'day-limit:';
const ENTRY = /^day-limit:(\d{4}-\d{2}-\d{2}):n[1-9]\d*$/u;
export const dayOfEntry = (entry: string): string | undefined => ENTRY.exec(entry)?.[1];

/** How long a price may be missing before the owner is asked: a ferret that has just ended is often still being counted. */
export const ASK_AFTER_MS = 5 * 60_000;

/** "1 ferret has no known price". */
export const noPriceWords = (count: number): string =>
  `${String(count)} ferret${count === 1 ? ' has' : 's have'} no known price`;

/** How costs known only as "at least" are counted; empty when there are none. A limit reached early is then no riddle. */
export const uncertainWords = (count: number): string =>
  count === 0
    ? ''
    : `${String(count)} ferret${count === 1 ? "'s cost is" : "s' costs are"} known only as "at least", so ${count === 1 ? 'it counts' : 'each counts'} as the most it can be`;

/** How a day's question stands: `none` (never asked, or taken back), `open`, `go-on`, or `left` (the owner said wait, or put it away). */
export type DayStanding = 'none' | 'open' | 'go-on' | 'left';

export interface DayLimitItems {
  standing(day: string): Promise<DayStanding>;
  raise(day: string, found: NoPriceToday): Promise<void>;
  /** Takes back every open question but the one of `keep`. */
  withdraw(keep: string | undefined): Promise<void>;
}

export interface DayLimitPorts {
  readonly items: DayLimitItems;
  /** The owner's calendar day now, the same day Usage counts. */
  readonly today: () => string;
  readonly nowMs: () => number;
  /** Plans again now: the owner said go on. */
  readonly kick: () => void;
  readonly warn: (message: string) => void;
}

export class DayLimit {
  /** The day the owner said go on for, once read: it is not looked up again. */
  private goes: string | undefined;
  private since: number | undefined;
  /** The question left open at the last look (`undefined`: not looked yet), so a beat with nothing new asks Asks nothing. */
  private kept: { readonly day: string | undefined } | undefined;

  constructor(private readonly ports: DayLimitPorts) {}

  /** Whether the owner said the board goes on today though a price is missing. A read that fails is a no: nothing starts on a guess. */
  async goesOn(): Promise<boolean> {
    const day = this.ports.today();
    if (this.goes === day) return true;
    try {
      if ((await this.ports.items.standing(day)) !== 'go-on') return false;
    } catch (error) {
      this.ports.warn(`whether the owner said to go on today could not be read, so nothing starts: ${String(error)}`);
      return false;
    }
    this.goes = day;
    return true;
  }

  /** After a tick: asks once when a task waits only for a missing price, and takes the question back when there is none any more. Never rejects. */
  async look(report: WorkPlanReport): Promise<void> {
    // A plan that could not be made says nothing about prices.
    if (report.plan === null) return;
    const day = this.ports.today();
    const found = report.noPrice;
    // A scope Usage could not answer for may hide a missing price: today's question is then not taken back. It never keeps the owner from
    // being asked about a price that IS missing somewhere else: one project that cannot be read may stay so for ever.
    const unsure = found === undefined && report.spendUnread === true;
    try {
      const keep = found === undefined && !unsure ? undefined : day;
      if (this.kept === undefined || this.kept.day !== keep) {
        await this.ports.items.withdraw(keep);
        this.kept = { day: keep };
      }
      if (unsure) return;
      if (found === undefined) {
        this.since = undefined;
        return;
      }
      this.since ??= this.ports.nowMs();
      if (!report.plan.stalled.some(each => each.code === 'no-price')) return;
      if (this.ports.nowMs() - this.since < ASK_AFTER_MS) return;
      if ((await this.ports.items.standing(day)) === 'none') await this.ports.items.raise(day, found);
    } catch (error) {
      this.ports.warn(`the owner could not be asked about a ferret with no known price: ${String(error)}`);
    }
  }

  /** The owner's answer to a day's question; `undefined` when the entry is another's. Before it is recorded it is only checked. */
  apply(
    entry: string,
    said: { readonly effect: string; readonly choice?: string | undefined; readonly byOwner: boolean },
    committed: boolean,
  ): ItemApplied | undefined {
    const day = dayOfEntry(entry);
    if (day === undefined) return undefined;
    if (committed) {
      // It stands in the item itself: the next plan reads it there.
      if (said.choice === GO_ON) this.ports.kick();
      return 'applied';
    }
    if (said.effect === 'dismiss') return 'applied';
    if (said.effect !== 'choose' || (said.choice !== GO_ON && said.choice !== WAIT))
      return { refused: 'nobody reads words here: press one of the two answers', kind: 'final' };
    if (!said.byOwner) return { refused: 'only the owner lets work go on without a known price', kind: 'final' };
    if (day !== this.ports.today())
      return {
        refused: 'that day is over, and the limit counts anew today: there is nothing to answer',
        kind: 'final',
      };
    return 'applied';
  }
}
