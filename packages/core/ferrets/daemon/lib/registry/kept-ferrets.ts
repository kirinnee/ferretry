import { epochMs, type Instant, instantFromEpochMs } from '@ferretry/std';
import type { FerretId } from '../../../contract/index.ts';

/**
 * How long one that was let go still stays. Once deleting by age has begun, the next pass is a minute away and there is no way back from it, so a
 * press by mistake (a second tap on "Keep all", a finger that scrolls) is seen and taken back first.
 */
export const LET_GO_STAYS_MS = 24 * 60 * 60_000;

/** By ferret: when the owner pressed Keep, and when they let go of one. */
export interface Kept {
  readonly kept: Readonly<Record<string, Instant>>;
  readonly letGo: Readonly<Record<string, Instant>>;
}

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

  async #all(): Promise<Kept> {
    this.#known ??= await this.deps.read();
    return this.#known;
  }

  /** Every one nothing may delete now: the kept ones, and those let go of less than a day ago. */
  async held(): Promise<ReadonlySet<string>> {
    const { kept, letGo } = await this.#all();
    return new Set([...Object.keys(kept), ...Object.keys(letGo).filter(id => this.#stays(id) !== undefined)]);
  }

  /** Whether the owner keeps it. */
  async has(id: string): Promise<boolean> {
    return Object.hasOwn((await this.#all()).kept, id);
  }

  /** Until when one that was let go still stays; `undefined`: it was not, or its day is over. */
  async staysUntil(id: string): Promise<Instant | undefined> {
    await this.#all();
    return this.#stays(id);
  }

  /** Whether nothing may delete it now, with no wait, for the step that writes the tombstone: not read yet counts as kept. */
  holds(id: string): boolean {
    return this.#known === undefined || Object.hasOwn(this.#known.kept, id) || this.#stays(id) !== undefined;
  }

  #stays(id: string): Instant | undefined {
    const letGo = this.#known?.letGo;
    const at = letGo !== undefined && Object.hasOwn(letGo, id) ? letGo[id] : undefined;
    if (at === undefined) return undefined;
    const until = epochMs(at) + LET_GO_STAYS_MS;
    return until > epochMs(this.deps.now()) ? instantFromEpochMs(until) : undefined;
  }

  async set(ids: readonly FerretId[], keep: boolean): Promise<void> {
    const change = this.#tail.then(async () => {
      const now = this.deps.now();
      const held = await this.#all();
      const kept = new Map(Object.entries(held.kept));
      // Those whose day is over leave the file with the next change.
      const letGo = new Map(Object.entries(held.letGo).filter(([id]) => this.#stays(id) !== undefined));
      let changed = false;
      for (const id of ids) {
        if (!keep) {
          if (!kept.delete(id)) continue;
          letGo.set(id, now);
          // Asked in the same step as the mark is made: a ferret whose deletion has begun is never said to be kept.
        } else if (!kept.has(id) && this.deps.keepable(id)) {
          kept.set(id, now);
          letGo.delete(id);
        } else continue;
        changed = true;
      }
      if (!changed) return;
      this.#known = { kept: Object.fromEntries(kept), letGo: Object.fromEntries(letGo) };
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
