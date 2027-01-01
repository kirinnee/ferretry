import { oldDrawings } from '@ferretry/std/drawn-parts';

/** How far back a round that ended is looked at: its last messages, with the calls between them. */
const TAIL_EVENTS = 60;

interface WrittenEvent {
  readonly kind: string;
  readonly role?: string;
  readonly text?: string;
}

interface OldDrawingsPorts {
  /** The newest events of a ferret's transcript, or nothing when they cannot be read. */
  readonly tail: (ferret: string, limit: number) => Promise<readonly WrittenEvent[] | undefined>;
  /** Leaves the one sentence for the ferret's next message. Leaving it a second time is the same one: its id names the ferret alone. */
  readonly leave: (ferret: string) => Promise<boolean>;
  readonly warn: (message: string) => void;
}

/**
 * A FERRET THAT STILL DRAWS IN AN OLD LANGUAGE IN ITS CHAT, told once. When a round ends its messages are looked at; the first that holds such a drawing
 * leaves a sentence that goes with the next message the ferret gets anyway: no message of its own, no turn, and no second time.
 */
export class OldDrawings {
  readonly #told = new Set<string>();

  constructor(private readonly ports: OldDrawingsPorts) {}

  async look(ferret: string): Promise<void> {
    if (this.#told.has(ferret)) return;
    try {
      const events = await this.ports.tail(ferret, TAIL_EVENTS);
      const drew = events?.some(
        event => event.kind === 'message' && event.role === 'assistant' && oldDrawings(event.text ?? '').length > 0,
      );
      if (drew === true && (await this.ports.leave(ferret))) this.#told.add(ferret);
    } catch (error) {
      this.ports.warn(`conversation could not look for old drawings of ${ferret}: ${String(error)}`);
    }
  }

  forget(ferret: string): void {
    this.#told.delete(ferret);
  }
}
