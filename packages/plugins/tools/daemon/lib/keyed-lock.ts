/**
 * One act at a time per key. An add or a removal reads a tool's state, awaits, then writes; two of them on the same tool would
 * both pass their check before either wrote. Each key's acts run in the order they were asked, and a refused act never blocks
 * the next one.
 */
export class KeyedLock {
  readonly #tails = new Map<string, Promise<void>>();

  async run<T>(key: string, work: () => Promise<T>): Promise<T> {
    const before = this.#tails.get(key) ?? Promise.resolve();
    const done = before.then(work);
    const tail = done.then(
      () => undefined,
      () => undefined,
    );
    this.#tails.set(key, tail);
    try {
      return await done;
    } finally {
      if (this.#tails.get(key) === tail) this.#tails.delete(key);
    }
  }
}
