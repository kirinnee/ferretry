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
}

export class KeptBuilds {
  readonly #entries = new Map<string, Kept>();
  readonly #locks = new KeyedLock();

  constructor(private readonly deps: KeptBuildsDeps) {}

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
    const keep = new Set([...wanted, ...this.deps.programs().building()].map(buildKey));
    let dropped = false;
    for (const key of [...this.#entries.keys()]) if (!keep.has(key)) dropped = this.#entries.delete(key) || dropped;
    for (const key of await this.deps.folders.list()) if (!keep.has(key)) await this.deps.folders.drop(key);
    if (dropped) await this.#save();
  }

  async #save(): Promise<void> {
    await this.#locks.run('store', async () => await this.deps.store.write([...this.#entries.values()]));
  }
}
