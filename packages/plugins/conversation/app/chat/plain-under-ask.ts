/**
 * WHICH ASKS HAVE THEIR CHIP TAKEN OFF: the draft in that ask's message box is plain chat, not a reply to it. The draft outlives the page
 * (closed and opened again, or a refused send that puts its words back), so what the draft IS has to outlive it too: otherwise the same words
 * would come back under the chip, where Send may be the owner's answer. Kept for this page load, like the open question forms.
 */
class PlainUnderAsk {
  readonly #plain = new Set<string>();
  readonly #listeners = new Set<() => void>();

  readonly has = (key: string): boolean => this.#plain.has(key);

  readonly set = (key: string, plain: boolean): void => {
    if (plain === this.#plain.has(key)) return;
    if (plain) this.#plain.add(key);
    else this.#plain.delete(key);
    for (const listener of [...this.#listeners]) listener();
  };

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };
}

export const plainUnderAsk = new PlainUnderAsk();
