import { APP_STORAGE } from '../storage/names.ts';
import { type KeyValueStore, readRecord, removeRecord, writeRecord } from '../storage/records.ts';
import { type Layout, type LayoutOverrides, parseOverrides, setDeviceOverride } from './layout.ts';
import { z } from 'zod';

/** The stamp every stored record carries: the shape of `fy:app:layout` on a device that has saved a layout. */
const SHELL_STAMP = 'v4';

const StoredLayoutSchema = z.strictObject({ shell: z.literal(SHELL_STAMP), overrides: z.unknown() });

/** The value saved under `fy:app:layout`: the overrides, stamped. The one place the stored shape is written. */
export const storedOverrides = (overrides: LayoutOverrides) => ({ shell: SHELL_STAMP, overrides });

/**
 * THIS DEVICE'S LAYOUT CHANGES (`--device`, §5.3), kept in the app (`fy:app:layout`, §9.4) and never on a daemon. A
 * layout applies to the owner on every device by default; these keys sit on top of it here only, so a phone and a
 * laptop can differ. Shaped for `useSyncExternalStore`: `snapshot()` is identity-stable between commits.
 */
export class DeviceLayoutStore {
  readonly #storage: KeyValueStore | null;
  readonly #listeners = new Set<() => void>();
  #snapshot: LayoutOverrides | null = null;
  #persisted: boolean;

  constructor(storage: KeyValueStore | null) {
    this.#storage = storage;
    this.#persisted = storage !== null;
  }

  /** `false` once the browser refused a write (or has no storage): what this page holds is then more than what is kept. */
  get persisted(): boolean {
    return this.#persisted;
  }

  snapshot = (): LayoutOverrides => {
    this.#snapshot ??= this.#load();
    return this.#snapshot;
  };

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  /** `layout set --device <path> <value>` against the layout in force. Answers the refusal, or `undefined`. */
  set(base: Layout, path: string, value: string): string | undefined {
    const edited = setDeviceOverride(base, this.snapshot(), path, value);
    if (!edited.ok) return edited.error;
    this.#commit(edited.overrides);
    this.#persisted = writeRecord(this.#storage, APP_STORAGE.layout, storedOverrides(edited.overrides));
    return undefined;
  }

  /** The word this device holds for one single-word key (`nav.side`, `phone.density`), or `undefined` when it sets none. */
  valueAt(path: string): string | undefined {
    let cursor: unknown = this.snapshot();
    for (const key of path.split('.')) {
      if (typeof cursor !== 'object' || cursor === null) return undefined;
      cursor = (cursor as Record<string, unknown>)[key];
    }
    return typeof cursor === 'string' ? cursor : undefined;
  }

  /**
   * Puts ONE key back to what it held: `value`, or no value at all (`undefined`), so a key this device never set is not left
   * behind as one it did, and a record with nothing left is removed as it was before. Every other key stays as it is.
   * Throws a sentence when what comes out is not a layout's overrides.
   */
  restore(path: string, value: string | undefined): void {
    const keys = path.split('.');
    const draft = structuredClone(this.snapshot()) as Record<string, unknown>;
    const trail: Record<string, unknown>[] = [draft];
    let cursor = draft;
    for (const key of keys.slice(0, -1)) {
      const next = cursor[key];
      if (typeof next !== 'object' || next === null || Array.isArray(next)) {
        if (value === undefined) return;
        cursor[key] = {};
      }
      cursor = cursor[key] as Record<string, unknown>;
      trail.push(cursor);
    }
    const last = keys[keys.length - 1] as string;
    if (value === undefined) delete cursor[last];
    else cursor[last] = value;
    // An object this left empty goes too, deepest first, so `phone: { nav: {} }` is not what Undo leaves behind.
    for (let depth = keys.length - 1; depth > 0; depth -= 1) {
      const emptied = trail[depth];
      if (emptied !== undefined && Object.keys(emptied).length === 0)
        delete (trail[depth - 1] as Record<string, unknown>)[keys[depth - 1] as string];
    }
    const next = parseOverrides(draft);
    if (next === undefined) throw new Error('this device could not put it back');
    this.#commit(next);
    if (Object.keys(next).length === 0) removeRecord(this.#storage, APP_STORAGE.layout);
    else this.#persisted = writeRecord(this.#storage, APP_STORAGE.layout, storedOverrides(next));
  }

  /** `layout reset --device`: this device follows the owner's layout again. */
  reset(): void {
    removeRecord(this.#storage, APP_STORAGE.layout);
    this.#commit({});
  }

  /** Take on what another tab wrote, without writing it back. */
  adopt(): void {
    const next = this.#load();
    if (JSON.stringify(next) !== JSON.stringify(this.snapshot())) this.#commit(next);
  }

  #commit(next: LayoutOverrides): void {
    this.#snapshot = next;
    for (const listener of this.#listeners) listener();
  }

  #load(): LayoutOverrides {
    const saved = StoredLayoutSchema.safeParse(readRecord(this.#storage, APP_STORAGE.layout, z.unknown()));
    return (saved.success ? parseOverrides(saved.data.overrides) : undefined) ?? {};
  }
}
