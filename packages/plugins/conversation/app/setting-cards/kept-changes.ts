/**
 * WHAT THIS DEVICE'S PERSON KEPT THROUGH A SETTING CARD, so a card drawn again (a reload, the chat opened a day later)
 * knows it was pressed: Undo still has the old value to put back, and "one step slower" is never offered a second time.
 *
 * SOLE OWNER of `fy:conversation:setting-changes`. It holds setting names, old and new values and times, nothing a ferret
 * wrote and no secret; the newest {@link LIMIT} are kept, for this browser only. Anything unreadable in it is dropped, and
 * a browser that refuses storage keeps the record in memory.
 */
import { type KeyValueStore, localKey, readRecord, writeRecord } from '@ferretry/app';
import { z } from 'zod';

export const KEPT_CHANGES_KEY = localKey('conversation', 'setting-changes');
const LIMIT = 50;

const KeptChangeSchema = z.object({
  /** The command that asked for it (`cardKey`, `card-lines.ts`). */
  card: z.string().max(300),
  name: z.string().max(100),
  old: z.string().max(4_000),
  value: z.string().max(4_000),
  /** What puts back exactly the old state, where that is more than `old` (`SettingBinding.mark`). */
  mark: z.string().max(4_000).optional(),
  /** `everywhere`: kept on the machine for every device, not only here; Undo then goes through the machine too. */
  scope: z.literal('everywhere').optional(),
  at: z.number(),
  undone: z.literal(true).optional(),
});
export type KeptChange = z.infer<typeof KeptChangeSchema>;

const sameLine = (a: Pick<KeptChange, 'card' | 'name'>, b: Pick<KeptChange, 'card' | 'name'>): boolean =>
  a.card === b.card && a.name === b.name;

export class KeptChanges {
  readonly #storage: KeyValueStore | null;
  readonly #listeners = new Set<() => void>();
  #snapshot: readonly KeptChange[] | undefined;
  /** The last write was refused (a full storage may still be read): what this page knows is then more than what is stored. */
  #refused = false;

  constructor(storage: KeyValueStore | null) {
    this.#storage = storage;
  }

  /** Identity-stable between changes, for `useSyncExternalStore`. */
  readonly snapshot = (): readonly KeptChange[] => {
    this.#snapshot ??= this.#load() ?? [];
    return this.#snapshot;
  };

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    const target = typeof window === 'undefined' ? undefined : window;
    const onStorage = (event: StorageEvent): void => {
      if (event.key === null || event.key === KEPT_CHANGES_KEY) this.#commit(this.#current([]));
    };
    target?.addEventListener('storage', onStorage);
    return () => {
      this.#listeners.delete(listener);
      target?.removeEventListener('storage', onStorage);
    };
  };

  /** Records a press, in place of an earlier record of the same line. */
  keep(changes: readonly KeptChange[]): void {
    this.#write(all => [...all.filter(each => !changes.some(change => sameLine(change, each))), ...changes]);
  }

  /** Marks lines as put back; the record stays, so the card offers the same value again and never another step. */
  undone(lines: readonly Pick<KeptChange, 'card' | 'name'>[]): void {
    this.#write(all =>
      all.map(each => (lines.some(line => sameLine(line, each)) ? { ...each, undone: true as const } : each)),
    );
  }

  /** Over what storage holds NOW: another tab may have written since this one read. */
  #write(change: (all: readonly KeptChange[]) => readonly KeptChange[]): void {
    const next = change(this.#current(this.snapshot())).slice(-LIMIT);
    this.#refused = !writeRecord(this.#storage, KEPT_CHANGES_KEY, next);
    this.#commit(next);
  }

  /** What storage holds now (`otherwise` when that is nothing), under what this page could not store. */
  #current(otherwise: readonly KeptChange[]): readonly KeptChange[] {
    const stored = this.#load();
    if (!this.#refused) return stored ?? otherwise;
    const mine = this.snapshot();
    return [...(stored ?? []).filter(each => !mine.some(line => sameLine(line, each))), ...mine];
  }

  #commit(next: readonly KeptChange[]): void {
    this.#snapshot = next;
    for (const listener of [...this.#listeners]) listener();
  }

  /** The stored list, each entry on its own; `undefined` when nothing readable is stored. */
  #load(): readonly KeptChange[] | undefined {
    const stored = readRecord(this.#storage, KEPT_CHANGES_KEY, z.array(z.unknown()));
    return stored?.flatMap(each => {
      const read = KeptChangeSchema.safeParse(each);
      return read.success ? [read.data] : [];
    });
  }
}

const browserStorage = (): KeyValueStore | null => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
};

let shared: KeptChanges | undefined;
/** The page's one record, made on first use. */
export const keptChanges = (): KeptChanges => {
  shared ??= new KeptChanges(browserStorage());
  return shared;
};
