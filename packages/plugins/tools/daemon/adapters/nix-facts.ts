import { milliseconds } from '@ferretry/std';
import type { SpawnPort } from '@ferretry/kernel/contract';
import type { FlakeFacts, ToolFlake } from '../lib/ports.ts';
import { lockedReference } from './nix-programs.ts';

/** Under the listener's idle limit, so a request that waits for one of these is answered and not reset. */
const FETCH_TIMEOUT_MS = 180_000;
const FEATURES = ['--extra-experimental-features', 'nix-command flakes'] as const;
const VERSION = /^[^\s\p{Cc}]{1,100}$/u;
const SRI = /^sha256-[A-Za-z0-9+/]{43}=$/u;

/** Reads a flake with `nix`: its package's version, and the hash of an address. A version is read once per locked flake. */
export class NixFacts implements FlakeFacts {
  readonly #versions = new Map<string, string>();

  constructor(private readonly spawn: Pick<SpawnPort, 'run'>) {}

  async version(flake: ToolFlake): Promise<string | undefined> {
    const reference = lockedReference(flake.ref, flake.lock);
    const kept = this.#versions.get(reference);
    if (kept !== undefined || !reference.includes('#')) return kept;
    const said = await this.#nix(['eval', '--raw', ...FEATURES, `${reference}.version`]);
    const version = said?.exitCode === 0 ? said.stdout.trim() : '';
    if (!VERSION.test(version)) return undefined;
    this.#versions.set(reference, version);
    return version;
  }

  async present(out: string): Promise<boolean> {
    const said = await this.#nix(['path-info', ...FEATURES, out]);
    // Nix that cannot be asked says nothing about the program: keep it, and a run that fails to start forgets it.
    return said === undefined || said.exitCode === 0;
  }

  async lock(ref: string): Promise<{ readonly lock: string } | { readonly refused: string }> {
    const said = await this.#nix(['flake', 'prefetch', '--json', ...FEATURES, ref]);
    if (said === undefined) return { refused: 'Tools need Nix on this machine, and `nix` could not be started' };
    let hash: unknown;
    try {
      hash = said.exitCode === 0 ? (JSON.parse(said.stdout) as { readonly hash?: unknown }).hash : undefined;
    } catch {
      hash = undefined;
    }
    return typeof hash === 'string' && SRI.test(hash)
      ? { lock: hash }
      : { refused: 'Nix could not fetch that revision of nixpkgs; try again when online' };
  }

  async #nix(args: readonly string[]) {
    try {
      return await this.spawn.run('nix', [...args], { sealed: true, timeout: milliseconds(FETCH_TIMEOUT_MS) });
    } catch {
      return undefined;
    }
  }
}
