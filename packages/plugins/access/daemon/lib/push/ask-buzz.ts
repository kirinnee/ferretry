import type { BuzzWords } from '@ferretry/core-asks/contract/v2';
import type { Instant } from '@ferretry/std';
import type { AskBuzzRecord } from '../../../contract/index.ts';
import { askBuzzKey, askBuzzKind, askBuzzWords, type BuzzableAsk } from './ask-buzz-moment.ts';

/** The durable memory of which asks already buzzed. A rejection means the ledger cannot testify. */
export interface AskBuzzLedger {
  has(key: string): Promise<boolean>;
  append(record: AskBuzzRecord): Promise<void>;
  /** Drops one key (its ask is closed or answered, so it can never buzz again). Unknown: nothing. */
  forget(key: string): Promise<void>;
}

export interface AskBuzzerOptions {
  readonly ledger: AskBuzzLedger;
  /**
   * Sends one push to every live enrolment; resolves how many devices it reached. `cancelled` says the ask closed meanwhile:
   * the sender must read it right before it dispatches, AFTER its own enrolment lookup, and send nothing when it is true.
   */
  readonly buzz: (words: BuzzWords, cancelled: () => boolean) => Promise<number>;
  readonly now: () => Instant;
  /** Where a failed buzz is said. Buzzing stays total. */
  readonly warn?: (message: string) => void;
}

/**
 * THE PHONE'S BUZZ FOR AN ASK, sent by Access (which owns push) so it reaches the owner with the Agenda plugin off. An ask
 * buzzes on its own for exactly two reasons (docs/notifications.md): it is a task's question (a card's ask, or an item in which
 * the owner decides about a task), or a notice that asked for the phone
 * (`fy notify --buzz`). Each ask is recorded under its own key BEFORE the send, so a repeat of the same event is no second
 * buzz, across restarts too: AT MOST ONCE (a crash between the two loses the buzz, never doubles it, which is the right way
 * to fail for a phone). One key is serialised, so two callers racing on it buzz once. The key is dropped when its ask
 * closes ({@link AskBuzzer.settle}), which keeps the ledger to the asks still open. Agenda no longer sends this buzz, so it
 * can never reach the phone twice.
 */
export class AskBuzzer {
  readonly #inFlight = new Map<string, Promise<boolean>>();
  /** Keys whose ask closed while a buzz for them was still running: that buzz must not send, and must leave no key. */
  readonly #settled = new Set<string>();

  constructor(private readonly options: AskBuzzerOptions) {}

  /** Buzzes once for `ask`, when it is a moment that buzzes. Resolves whether a device was reached. Total. */
  buzz(ask: BuzzableAsk): Promise<boolean> {
    const kind = askBuzzKind(ask);
    if (kind === undefined) return Promise.resolve(false);
    const key = askBuzzKey(ask.id);
    const running = this.#inFlight.get(key);
    if (running !== undefined) return running.then(() => false);
    const run = this.#make(key, kind, ask).finally(() => {
      this.#inFlight.delete(key);
      this.#settled.delete(key);
    });
    this.#inFlight.set(key, run);
    return run;
  }

  /**
   * An ask closed or was answered: its key is no longer kept, and a buzz for it still looking up is cancelled. A running buzz
   * is awaited first, so the forget cannot run ahead of its append and leave the key behind. Total.
   */
  async settle(ask: string): Promise<void> {
    const key = askBuzzKey(ask);
    try {
      const running = this.#inFlight.get(key);
      if (running !== undefined) {
        this.#settled.add(key);
        await running;
      }
      await this.options.ledger.forget(key);
    } catch (error) {
      this.options.warn?.(
        `an ask's buzz record could not be dropped: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async #make(key: string, kind: AskBuzzRecord['kind'], ask: BuzzableAsk): Promise<boolean> {
    try {
      if ((await this.options.ledger.has(key)) || this.#settled.has(key)) return false;
      await this.options.ledger.append({ format: 1, key, at: this.options.now(), kind });
      if (this.#settled.has(key)) return false;
      return (await this.options.buzz(askBuzzWords(ask), () => this.#settled.has(key))) > 0;
    } catch (error) {
      this.options.warn?.(`an ask's buzz could not be made: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }
}
