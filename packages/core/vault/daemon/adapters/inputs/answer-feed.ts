import { type AsksApiV2, answerCursor, type AskAnswerV2, isOwner } from '@ferretry/core-asks/contract/v2';
import { requestOfInputKey } from './asks.ts';

/** What the feed needs of Asks: the answers to the asks Vault raised, and one ask to read back. */
export type InputAnswerFeedPort = Pick<AsksApiV2, 'answers' | 'show'>;

/** Where the feed has read to: one durable cursor for the machine. */
export interface InputAnswerCursorStore {
  read(): Promise<string | undefined>;
  write(cursor: string): Promise<void>;
}

/**
 * THE OWNER'S DISMISSALS OF AN INPUT CARD. An input card is never answered as an ask (the value is typed in Vault's own
 * form, and Vault's `apply` refuses every answer), so the one owner act that matters here is a dismissal: the owner
 * cleared the card, so the request ends. The store lists it among the owner's acts with its `effect`; this reads them
 * from a durable cursor (at boot and on every wake-up) so a dismissal committed while Vault was off is owed, never lost.
 *
 * It acts ONLY on an answer that is all of: on one of Vault's own cards (the raise key `vault.input:`), a `dismiss`, and
 * given by the OWNER (`isOwner`): a lead's act over its sub-ferret, or anything else, ends nothing. Each answer is read
 * once (the cursor) and ending a request is itself a no-op for a card that is not the request's current pending one, so
 * an answer seen twice changes nothing the second time.
 *
 * A pass stops at the first answer whose handling THROWS (the cursor stays before it and it is read again), and at a page
 * that moved the cursor nowhere (`next` is not trusted to advance: a feed that repeats itself is not an endless loop).
 */
export class InputAnswerFeed {
  /** The pass in flight, so two wake-ups are one pass (and one more after it when asked while it ran). */
  #running: Promise<void> | undefined;
  #again = false;

  constructor(
    private readonly asks: InputAnswerFeedPort,
    private readonly cursor: InputAnswerCursorStore,
    private readonly dismissed: (ferret: string, ask: string) => Promise<void>,
  ) {}

  /** Reads and applies what is owed. Throws when Asks, the cursor or a dismissal failed: the caller tries again. */
  async drain(): Promise<void> {
    if (this.#running !== undefined) {
      this.#again = true;
      return await this.#running;
    }
    const pass = (async () => {
      do {
        this.#again = false;
        await this.#pass();
      } while (this.#again);
    })();
    this.#running = pass;
    try {
      await pass;
    } finally {
      this.#running = undefined;
    }
  }

  async #pass(): Promise<void> {
    let after = await this.cursor.read();
    for (;;) {
      const page = await this.asks.answers({}, after);
      const before = after;
      for (const answer of page.rows) {
        await this.#handle(answer);
        after = answerCursor(answer);
        await this.cursor.write(after);
      }
      if (page.next === null || after === before) return;
    }
  }

  async #handle(answer: AskAnswerV2): Promise<void> {
    if (requestOfInputKey(answer.raiseKey) === undefined) return;
    if (answer.answer.effect !== 'dismiss' || !isOwner(answer.by)) return;
    const ask = await this.asks.show(answer.ask);
    // The ask says whose card it is: the ferret it is about. A card of something other than a ferret is not Vault's.
    if (ask === undefined || ask.about.kind !== 'ferret') return;
    await this.dismissed(ask.about.ref, answer.ask);
  }
}
