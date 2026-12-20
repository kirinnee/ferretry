/**
 * The phone numbers its fingers 0..9; a browser numbers pointers however it likes. This hands each pointer that is down
 * the lowest free finger number and takes it back when it lifts, so two fingers on the glass are fingers 0 and 1 for as
 * long as they stay (true multi-touch: the design says a mouse is not pretending).
 */
export class TouchSlots {
  readonly #slots = new Map<number, number>();

  /** The finger number for a pointer that just went down; `undefined` when all ten are down already. */
  down(pointerId: number): number | undefined {
    const known = this.#slots.get(pointerId);
    if (known !== undefined) return known;
    const used = new Set(this.#slots.values());
    for (let slot = 0; slot < 10; slot += 1) {
      if (!used.has(slot)) {
        this.#slots.set(pointerId, slot);
        return slot;
      }
    }
    return undefined;
  }

  /** The finger number of a pointer that is down, or `undefined` for one that is not (a hover moves nothing). */
  of(pointerId: number): number | undefined {
    return this.#slots.get(pointerId);
  }

  /** The pointer lifted or was cancelled: returns the finger number it held. */
  up(pointerId: number): number | undefined {
    const slot = this.#slots.get(pointerId);
    this.#slots.delete(pointerId);
    return slot;
  }
}
