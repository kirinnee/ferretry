import { type ApplyingAnswer, type AsksApiV2, type AskAnswerV2, answerCursor } from '@ferretry/core-asks/contract/v2';
import { carriesFormWords } from '../lib/agenda-answer.ts';
import { entryOfKey } from './question-asks.ts';

/** What the feed needs of Asks: the answers to the asks Conversation raised, from a cursor. */
export type AnswerFeedPort = Pick<AsksApiV2, 'answers'>;

/** Where the feed has read to: one durable cursor for the machine. */
export interface AnswerCursorStore {
  read(): Promise<string | undefined>;
  write(cursor: string): Promise<void>;
}

/**
 * THE ANSWERS FEED. `apply` is how an answer reaches a question's form BEFORE the card counts as answered, but an answer
 * can also land without it (Conversation was off, or its source was not registered yet, or a restart came between the
 * commit and the typing). Asks then OWES the answer, and the raiser reads it back with `answers`. This reads them, from a
 * durable cursor, and hands each question answer to the very same `apply` — which already applies one answer once, by
 * its `answerId` (the durable receipt), so an answer seen through `apply` AND through here is typed once.
 *
 * A pass stops at the first answer whose apply THROWS (nothing is lost: the cursor stays before it and it is read
 * again); a refusal is the question's answer ("not waiting any more", the owner answered in the chat) and moves on.
 */
export class AnswerFeed {
  /** The pass in flight, so two wake-ups are one pass (and one more after it when asked while it ran). */
  #running: Promise<void> | undefined;
  #again = false;

  constructor(
    private readonly asks: AnswerFeedPort,
    private readonly cursor: AnswerCursorStore,
    private readonly apply: (answer: ApplyingAnswer) => Promise<'applied' | { readonly refused: string }>,
    private readonly log: { readonly info: (message: string) => void },
  ) {}

  /** Reads and applies what is owed. Throws when Asks, the cursor or an apply failed: the caller tries again. */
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
      for (const answer of page.rows) {
        await this.#handle(answer);
        after = answerCursor(answer);
        await this.cursor.write(after);
      }
      if (page.next === null) return;
    }
  }

  async #handle(answer: AskAnswerV2): Promise<void> {
    // A prompt's task (the owner's word is held, nothing is typed) and any key that is not a question's are not the form's.
    if (entryOfKey(answer.raiseKey) === undefined) return;
    // The feed lists every owner act; only the ones that carry the owner's words for the form are typed (a dismissal is not).
    if (!carriesFormWords(answer.answer)) return;
    const { sequence: _sequence, ...applying } = answer;
    const result = await this.apply(applying);
    if (result !== 'applied')
      this.log.info(`conversation did not type the answer ${answer.answerId} into a form: ${result.refused}`);
  }
}
