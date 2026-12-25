/**
 * THE ONE DAILY DOLLAR STOP, for EVERY lane that asks Jev (the stuck question, the sweep's big check, the decision API). The stored day
 * (`triageDay`) is written inside the sweep's exclusive section, and a look can hold that section for a long time (after a restart:
 * minutes), so the stop does not wait for it:
 *
 *  - `claim` reads the stored day, counts what is already spent but not yet stored (`pending`) and what is on its way (`inflight`,
 *    the estimated price taken BEFORE the call), and answers `undefined` when the day or the hour has no room. The check and the
 *    reservation follow the read with nothing between them, so five asks at the same moment with room for one make one call;
 *  - `settle` puts the real cost into `pending` at once, so the next claim already sees it, and the answer goes back without
 *    waiting; the stored day takes the sum when the section is free, and the sum is KEPT until a write succeeds;
 *  - a day that cannot be read is no stop: `claim` throws and the caller answers "not sure" without asking (fail closed).
 */
import { estimateAskUsd, jevAskFits } from './triage.ts';
import type { DecisionSpend, SpendTicket } from './decisions.ts';

export interface SpendStopDay {
  /** What the stored day and the stored hour have spent, and the cap they answer to. */
  readonly usd: number;
  readonly hourUsd: number;
  readonly capUsd: number;
  readonly usdPerMillionInputTokens: number;
}

export interface SpendStopDeps {
  /** The stored day. Throws when it cannot be read. */
  readonly day: () => Promise<SpendStopDay>;
  /** Add a sum to the stored day, inside the sweep's section. May fail or wait. */
  readonly write: (costUsd: number) => Promise<void>;
}

/**
 * What to book for a judgement that came back: its own cost, and NOTHING when the call was never sent (no key, refused before the send:
 * no `costUsd`). The estimate stands only when the call THREW (`provider_error` with no cost), which `settle(undefined)` books.
 */
export function costToBook(judgement: {
  readonly costUsd?: number;
  readonly failure?: { readonly code: string };
}): number | undefined {
  return judgement.costUsd ?? (judgement.failure?.code === 'provider_error' ? undefined : 0);
}

export class SpendStop implements DecisionSpend {
  #pending = 0;
  #inflight = 0;
  #written = 0;
  #flush: Promise<void> | undefined;

  constructor(private readonly deps: SpendStopDeps) {}

  async claim(estimatedChars: number): Promise<SpendTicket | undefined> {
    if (this.#pending > 0) this.#flushSoon();
    const writtenBefore = this.#written;
    const day = await this.deps.day();
    // What a write finished while the day was being read may or may not be in it: counting it twice only errs toward closed.
    const taken = this.#pending + this.#inflight + (this.#written - writtenBefore);
    const price = day.usdPerMillionInputTokens;
    const estimate = estimateAskUsd(estimatedChars, price);
    // This ask's own estimate is part of the question: the first ask is no exception to the stop.
    if (!jevAskFits({ dayUsd: day.usd + taken, hourUsd: day.hourUsd + taken }, day.capUsd, estimate)) return undefined;
    this.#inflight += estimate;
    let settled = false;
    return {
      usdPerMillionInputTokens: price,
      settle: (costUsd?: number) => {
        if (settled) return;
        settled = true;
        this.#inflight -= estimate;
        this.#pending += costUsd ?? estimate;
        this.#flushSoon();
      },
    };
  }

  /** Resolves when no write is running: for a test, and for a shutdown that wants the sum stored. */
  async idle(): Promise<void> {
    await this.#flush;
  }

  #flushSoon(): void {
    if (this.#flush !== undefined || !(this.#pending > 0)) return;
    this.#flush = this.#drain().finally(() => {
      this.#flush = undefined;
    });
  }

  async #drain(): Promise<void> {
    while (this.#pending > 0) {
      const amount = this.#pending;
      try {
        await this.deps.write(amount);
      } catch {
        return; // kept in `pending`: the stop still bites, and the next settle or claim tries again
      }
      this.#written += amount;
      this.#pending -= amount;
    }
  }
}
