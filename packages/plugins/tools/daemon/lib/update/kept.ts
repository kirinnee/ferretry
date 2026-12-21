/**
 * The built programs Tools keeps (TL-5): each build leaves a Nix GC root in this plugin's own folder and a record of where it
 * came out. So a garbage collection never takes the program a project runs or the one undo goes back to, undo needs neither a
 * build nor the network, and after a restart the kept program runs before anything is built.
 */
import { type KeptBuildsFile, nixpkgsAttribute } from '../../../contract/index.ts';
import { KeyedLock } from '../keyed-lock.ts';
import type { BuildFolders, FlakeFacts, KeptProgramSlots, KeptStore, StorePresence, ToolFlake } from '../ports.ts';

type Kept = KeptBuildsFile['builds'][number];

/** The folder name of one locked flake: its content hash and, when it is one, the attribute built from it. */
export const buildKey = (flake: ToolFlake): string => {
  const hash = flake.lock.slice('sha256-'.length).replace(/=/gu, '').replace(/\+/gu, '-').replace(/\//gu, '_');
  const attribute = nixpkgsAttribute(flake.ref) ?? flake.ref.split('#')[1] ?? '';
  return attribute === '' ? hash : `${hash}.${attribute.replace(/[^A-Za-z0-9_+.-]/gu, '-').slice(0, 80)}`;
};

export interface KeptBuildsDeps {
  readonly store: KeptStore;
  readonly folders: BuildFolders;
  readonly facts: Pick<FlakeFacts, 'version'> & StorePresence;
  readonly programs: () => KeptProgramSlots;
  /** The daemon's log: names only. */
  readonly warn: (line: string) => void;
  /** Queue a fresh read of project wants after a protected build or change ends. */
  readonly resweep?: () => void;
  /** A held install can name a program its effective file cannot show yet. */
  readonly retained?: () => Promise<boolean>;
}

export class KeptBuilds {
  readonly #entries = new Map<string, Kept>();
  readonly #locks = new KeyedLock();
  readonly #deferred = new Set<string>();
  #leases = 0;
  #sweepNeeded = false;

  constructor(private readonly deps: KeptBuildsDeps) {}

  /** Pending writes keep their programs until their one project write has settled. */
  async lease(): Promise<() => void> {
    await this.#locks.run('roots', async () => {
      this.#leases += 1;
    });
    let open = true;
    return () => {
      if (!open) return;
      open = false;
      this.#leases -= 1;
      if (this.#leases === 0 && this.#sweepNeeded) {
        this.#sweepNeeded = false;
        this.deps.resweep?.();
      }
    };
  }

  /** Called after the program slot stops being building, on success and failure. */
  settled(flake: ToolFlake): void {
    if (this.#deferred.delete(buildKey(flake))) this.deps.resweep?.();
  }

  /** At boot, before any build is queued: every kept program that is still on disk is usable at once. Needs no network. */
  async restore(): Promise<void> {
    const stored = await this.deps.store.read();
    let lost = false;
    for (const kept of stored) {
      if (await this.deps.facts.present(kept.out)) {
        this.#entries.set(buildKey(kept), kept);
        this.deps.programs().restore(kept, kept.out);
      } else lost = true;
    }
    if (lost) await this.#save();
  }

  /** Where the out link of this flake's build goes; its folder is made. */
  async link(flake: ToolFlake): Promise<string> {
    return await this.deps.folders.link(buildKey(flake));
  }

  async built(flake: ToolFlake, out: string): Promise<void> {
    const version = await this.deps.facts.version(flake);
    this.#entries.set(buildKey(flake), {
      ref: flake.ref,
      lock: flake.lock,
      out,
      ...(version === undefined ? {} : { version }),
    });
    await this.#save();
  }

  /** A kept program did not start: what is recorded of it is no longer true. */
  forgotten(flake: ToolFlake): void {
    if (this.#entries.delete(buildKey(flake)))
      void this.#save().catch(() => this.deps.warn('Tools: could not record a lost build'));
  }

  /** The version of a kept program, so it can be named with no network. */
  version(flake: ToolFlake): string | undefined {
    return this.#entries.get(buildKey(flake))?.version;
  }

  /**
   * Lets go of every program no project asks for or can undo to, so Nix may collect it. One being built is left alone.
   */
  async sweep(wanted: readonly ToolFlake[]): Promise<void> {
    await this.#locks.run('roots', async () => {
      if (this.#leases > 0) {
        this.#sweepNeeded = true;
        return;
      }
      if (await this.deps.retained?.()) return;
      const desired = new Set(wanted.map(buildKey));
      const building = this.deps.programs().building();
      for (const flake of building) if (!desired.has(buildKey(flake))) this.#deferred.add(buildKey(flake));
      const keep = new Set([...desired, ...building.map(buildKey)]);
      let dropped = false;
      for (const [key, flake] of this.#entries)
        if (!keep.has(key)) {
          this.#entries.delete(key);
          this.deps.programs().forget?.(flake);
          dropped = true;
        }
      for (const key of await this.deps.folders.list()) if (!keep.has(key)) await this.deps.folders.drop(key);
      if (dropped) await this.#save();
    });
  }

  async #save(): Promise<void> {
    await this.#locks.run('store', async () => await this.deps.store.write([...this.#entries.values()]));
  }
}
