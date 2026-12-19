import { milliseconds } from '@ferretry/std';
import type { SpawnPort } from '@ferretry/kernel/contract';
import type { ToolPrograms } from '../lib/ports.ts';

/** A cold build can take a long while (the design measured 30 minutes for a tool list); a run waits for it, once. */
const BUILD_TIMEOUT_MS = 20 * 60_000;
/** What `nix build --print-out-paths` prints: one absolute path (a store path), no space or control character. */
const OUT_PATH = /^\/[^\s\p{Cc}]+$/u;
const NO_NIX = 'Tools need Nix on this machine, and `nix` could not be started: install Nix, then run it again';
const MAX_NIX_SAYING = 300;

/**
 * A flake reference pinned by its hash: `nix` refuses a flake whose content is not the one the package named, so an unlocked
 * flake never changes under a run. The hash is an SRI string, so its `+`, `/` and `=` are written as the reference grammar needs.
 */
export const lockedReference = (ref: string, lock: string): string =>
  `${ref}${ref.includes('?') ? '&' : '?'}narHash=${encodeURIComponent(lock)}`;

type Built = { readonly out: string } | { readonly sentence: string };

/**
 * Builds a tool's flake with `nix build` (never `nix search`) and answers the path of a program in its `bin/`. A built path is
 * remembered for as long as the daemon runs, one build at a time per flake, so a second run does not build again.
 */
export class NixPrograms implements ToolPrograms {
  readonly #built = new Map<string, Promise<Built>>();

  constructor(private readonly spawn: Pick<SpawnPort, 'run'>) {}

  async locate(flake: { readonly ref: string; readonly lock: string }, name: string) {
    const key = `${flake.ref}\0${flake.lock}`;
    let building = this.#built.get(key);
    if (building === undefined) {
      building = this.#build(lockedReference(flake.ref, flake.lock));
      this.#built.set(key, building);
    }
    const built = await building;
    // A failed build is tried again on the next run, never remembered.
    if ('sentence' in built) {
      this.#built.delete(key);
      return { ok: false as const, sentence: built.sentence };
    }
    return { ok: true as const, path: `${built.out}/bin/${name}` };
  }

  async #build(reference: string): Promise<Built> {
    let built: Awaited<ReturnType<SpawnPort['run']>>;
    try {
      built = await this.spawn.run(
        'nix',
        ['build', '--no-link', '--print-out-paths', '--extra-experimental-features', 'nix-command flakes', reference],
        { sealed: true, timeout: milliseconds(BUILD_TIMEOUT_MS) },
      );
    } catch {
      return { sentence: NO_NIX };
    }
    const out = built.stdout
      .split('\n')
      .map(line => line.trim())
      .find(line => OUT_PATH.test(line));
    if (built.exitCode === 0 && out !== undefined) return { out };
    const said = built.stderr.trim().split('\n').at(-1)?.slice(0, MAX_NIX_SAYING) ?? '';
    return { sentence: `the tool's flake did not build${said === '' ? '' : ` (nix said: ${said})`}` };
  }
}
