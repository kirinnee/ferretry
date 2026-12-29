import type { Instant } from '@ferretry/std';
import type { FerretId } from '../../../contract/index.ts';

export type Kept = Readonly<Record<string, Instant>>;

export interface KeptFerretsDeps {
  /** What was written, empty when nothing was, and a rejection when it cannot be read (then nothing is deleted). */
  readonly read: () => Promise<Kept>;
  readonly write: (kept: Kept) => Promise<void>;
  readonly now: () => Instant;
  /** Whether it is still archived and no deletion of it has begun. */
  readonly keepable: (id: FerretId) => boolean;
}

/**
 * The ferrets the owner keeps: read once, then from memory; changes one after another. A Keep counts from the press, before it is on disk, so
 * a delete that looks in that moment sees it; one that cannot be written is taken back and the press fails.
 */
export class KeptFerrets {
  #known: Kept | undefined;
  #tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: KeptFerretsDeps) {}

  async all(): Promise<Kept> {
    this.#known ??= await this.deps.read();
    return this.#known;
  }

  async has(id: string): Promise<boolean> {
    return Object.hasOwn(await this.all(), id);
  }

  /** The same with no wait, for the step that writes the tombstone: not read yet counts as kept. */
  holds(id: string): boolean {
    return this.#known === undefined || Object.hasOwn(this.#known, id);
  }

  async set(ids: readonly FerretId[], keep: boolean): Promise<void> {
    const change = this.#tail.then(async () => {
      const kept = new Map(Object.entries(await this.all()));
      const before = kept.size;
      let changed = false;
      for (const id of ids) {
        if (!keep) changed = kept.delete(id) || changed;
        // Asked in the same step as the mark is made: a ferret whose deletion has begun is never said to be kept.
        else if (!kept.has(id) && this.deps.keepable(id)) kept.set(id, this.deps.now());
      }
      if (!changed && kept.size === before) return;
      const held = this.#known;
      this.#known = Object.fromEntries(kept);
      try {
        await this.deps.write(this.#known);
      } catch (error) {
        this.#known = held;
        throw error;
      }
    });
    this.#tail = change.catch(() => undefined);
    await change;
  }
}
