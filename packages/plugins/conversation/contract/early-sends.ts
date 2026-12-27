/**
 * A CARD THAT STANDS IN A FERRET'S CHAT BEFORE THE MACHINE'S OWN, for a send another part of the page is making (an answer pressed on an
 * agenda: the card the ferret gets is made by the daemon seconds later). The page that knows the send id puts the card here under it; the chat
 * draws it as a message "on its way" and takes it away the moment the machine's own row with that id (or its repeat `~2`, or the send it was
 * retried as, or the turn it was delivered inside) is there: never two. Nothing here is stored or sent; it is only what to draw until then.
 */

/** One card to draw before the machine's. */
export interface EarlySend {
  /** The id the machine's own row will have (`deliver:an_…` for an agenda answer). */
  readonly sendId: string;
  readonly daemonId: string;
  readonly ferretId: string;
  /** The words of the message as the machine will write them: the chat draws them as it draws the real one. */
  readonly message: string;
  /** When the owner pressed (ISO). */
  readonly at: string;
  /** Why it is not there yet, when the page knows ("the ferret is stopped: it waits until it runs"); absent: "on its way". */
  readonly waits?: string;
}

/** The cards of this page, as a small store the chat subscribes to. */
export class EarlySends {
  #cards = new Map<string, EarlySend>();
  #listeners = new Set<() => void>();
  #shown: readonly EarlySend[] = [];

  /** Draws `card` until the machine's own is there; the same send id again replaces it. */
  put(card: EarlySend): void {
    this.#cards.set(card.sendId, card);
    this.#changed();
  }

  /** Stops drawing the card of `sendId` (the machine's own is there, or the press was refused). */
  remove(sendId: string): void {
    if (this.#cards.delete(sendId)) this.#changed();
  }

  /** The cards now, in the order they were put; the same array until something changes. */
  snapshot = (): readonly EarlySend[] => this.#shown;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  #changed(): void {
    this.#shown = [...this.#cards.values()];
    for (const listener of this.#listeners) listener();
  }
}

/** The one store of this page: the part that presses puts into it, the chat reads it. */
export const earlySends = new EarlySends();
