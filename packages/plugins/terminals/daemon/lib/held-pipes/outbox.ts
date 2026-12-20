export type OfferOutcome = 'accepted' | 'busy' | 'too-large';
export interface OutboxLimits {
  readonly maxBytes: number;
  readonly maxMessages: number;
  readonly maxMessageBytes: number;
}
interface Message {
  remaining: number;
  state: 'waiting' | 'handed-over' | 'in-doubt';
}

/** Only a writer's drained-byte acknowledgement releases reservations. Child output never acknowledges input. */
export class Outbox {
  #bytes = 0;
  #messages: Message[] = [];
  constructor(private readonly limits: OutboxLimits) {}
  get pendingBytes(): number {
    return this.#bytes;
  }
  get pendingMessages(): number {
    return this.#messages.length;
  }

  offer(size: number): OfferOutcome {
    if (size > this.limits.maxMessageBytes) return 'too-large';
    if (this.#messages.length >= this.limits.maxMessages || this.#bytes + size > this.limits.maxBytes) return 'busy';
    this.#bytes += size;
    this.#messages.push({ remaining: size, state: 'waiting' });
    return 'accepted';
  }

  drain(bytes: number): void {
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > this.#bytes)
      throw new Error('invalid writer acknowledgement');
    this.#bytes -= bytes;
    while (this.#messages.length > 0) {
      const message = this.#messages[0] as Message;
      if (bytes < message.remaining) {
        message.remaining -= bytes;
        return;
      }
      bytes -= message.remaining;
      message.remaining = 0;
      message.state = 'handed-over';
      this.#messages.shift();
    }
  }

  /** Outstanding messages might be partial. Never replay them without protocol-level proof. */
  doubt(): void {
    for (const message of this.#messages) message.state = 'in-doubt';
  }
}
