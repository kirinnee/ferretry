/**
 * THE BOUNDED OUTBOX OF THE ONE WRITER. A pipe may hold only 8 KiB on a busy machine (spike S1: the user's pipe pages ran out and
 * the size could not grow), and the writer to it must never make the daemon wait: a blocking write stalled the event loop 3.7 s.
 * So the daemon never writes the pipe itself. It hands bytes to a writer process and counts what it has handed over that the
 * child has not yet answered; when that count is over the bound a send is refused `busy` at once, and never waits.
 *
 * The count is released when the child shows it is alive and reading: any line it writes back (`settle`). A child that stops
 * reading never answers, so what is stuck is bounded by `maxBytes` and `maxMessages`, whatever the caller does.
 *
 * Pure: it holds two numbers and answers; the caller does the writing.
 */
export type OfferOutcome = 'accepted' | 'busy' | 'too-large';

export interface OutboxLimits {
  /** The most bytes handed to the writer that the child has not answered since. */
  readonly maxBytes: number;
  /** The most messages in that state. */
  readonly maxMessages: number;
  /** The largest ONE message. A larger one is refused whole: a half message is a torn line. */
  readonly maxMessageBytes: number;
}

export class Outbox {
  #bytes = 0;
  #messages = 0;

  constructor(private readonly limits: OutboxLimits) {}

  get pendingBytes(): number {
    return this.#bytes;
  }

  get pendingMessages(): number {
    return this.#messages;
  }

  /** Whether `size` more bytes may go out now. Accepting counts them. */
  offer(size: number): OfferOutcome {
    if (size > this.limits.maxMessageBytes) return 'too-large';
    if (this.#messages + 1 > this.limits.maxMessages || this.#bytes + size > this.limits.maxBytes) return 'busy';
    this.#bytes += size;
    this.#messages += 1;
    return 'accepted';
  }

  /** The child answered: whatever was handed over before is no longer in doubt. */
  settle(): void {
    this.#bytes = 0;
    this.#messages = 0;
  }
}
