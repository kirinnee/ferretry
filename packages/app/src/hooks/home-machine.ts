import { z } from 'zod';
import { APP_STORAGE } from '../storage/names.ts';
import { type KeyValueStore, readRecord, removeRecord, writeRecord } from '../storage/records.ts';

const StoredSchema = z.strictObject({ home: z.string().min(1).max(200).optional(), layout: z.boolean().optional() });
type Stored = z.infer<typeof StoredSchema>;

/**
 * THE HOME MACHINE (docs: code plugins, "Two daemons"): the ONE machine the person lets change the whole app — add an
 * overlay, or a layout. It is a choice this device keeps, and a machine's data can never set or suggest it.
 *
 *   - One paired machine: that machine is home, with nothing to choose.
 *   - Several: none, until the person picks one.
 *   - The pick goes away when that machine is unpaired or revoked (it is simply not in the paired list any more).
 *
 * Also kept here, beside it: whether this device uses the home machine's plugin layout. Off by default.
 * Ordinary panels, menus and post-processing do not read this: they come from the machine the ferret is on.
 */
export class HomeMachine {
  readonly #storage: KeyValueStore | null;
  readonly #paired: () => readonly string[];
  readonly #listeners = new Set<() => void>();
  #stored: Stored | undefined;
  #version = 0;

  constructor(storage: KeyValueStore | null, paired: () => readonly string[]) {
    this.#storage = storage;
    this.#paired = paired;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  /** Moves when the choice or the layout switch changes (the paired list has its own signal). */
  version = (): number => this.#version;

  /** The machine allowed to change the whole app, or `undefined` for none. */
  get(): string | undefined {
    const paired = this.#paired();
    if (paired.length === 1) return paired[0];
    const home = this.#read().home;
    return home !== undefined && paired.includes(home) ? home : undefined;
  }

  /** Whether the person must choose (more than one machine and no valid pick). */
  needsChoice(): boolean {
    return this.#paired().length > 1 && this.get() === undefined;
  }

  /** The person's pick. A machine this device has not paired is ignored. */
  choose(daemon: string | undefined): void {
    if (daemon !== undefined && !this.#paired().includes(daemon)) return;
    this.#write({ ...this.#read(), home: daemon });
  }

  /** Whether this device draws the home machine's plugin layout. */
  layoutOn(): boolean {
    return this.#read().layout === true;
  }

  setLayoutOn(on: boolean): void {
    this.#write({ ...this.#read(), layout: on ? true : undefined });
  }

  /** Take on what another tab wrote, without writing it back. */
  adopt(): void {
    const next = this.#load();
    if (JSON.stringify(next) !== JSON.stringify(this.#read())) this.#commit(next);
  }

  #read(): Stored {
    this.#stored ??= this.#load();
    return this.#stored;
  }

  #load(): Stored {
    const saved = StoredSchema.safeParse(readRecord(this.#storage, APP_STORAGE.homeMachine, z.unknown()));
    return saved.success ? saved.data : {};
  }

  #write(next: Stored): void {
    const clean: Stored = {
      ...(next.home === undefined ? {} : { home: next.home }),
      ...(next.layout === true ? { layout: true } : {}),
    };
    if (clean.home === undefined && clean.layout === undefined) removeRecord(this.#storage, APP_STORAGE.homeMachine);
    else writeRecord(this.#storage, APP_STORAGE.homeMachine, clean);
    this.#commit(clean);
  }

  #commit(next: Stored): void {
    this.#stored = next;
    this.#version += 1;
    for (const listener of [...this.#listeners]) listener();
  }
}
