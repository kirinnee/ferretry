import { milliseconds } from '@ferretry/std';
import type { SpawnPort } from '@ferretry/kernel/contract';
import type { ProgramLocated, ToolFlake, ToolPrograms } from '../lib/ports.ts';

/** A cold build can take a long while (the design measured 30 minutes for a tool list); it runs in the background, never inside a request. */
const BUILD_TIMEOUT_MS = 20 * 60_000;
/** What `nix build --print-out-paths` prints: one absolute path (a store path), no space or control character. */
const OUT_PATH = /^\/[^\s\p{Cc}]+$/u;
const NO_NIX = 'Tools need Nix on this machine, and `nix` could not be started: install Nix, then run it again';
const MAX_NIX_SAYING = 300;

/**
 * A flake reference pinned by its hash: `nix` refuses a flake whose content is not the one the package named, so an unlocked
 * flake never changes under a run. The hash is an SRI string, so its `+`, `/` and `=` are written as the reference grammar needs.
 * The hash goes in the reference's query, BEFORE the `#attribute`: after it, nix reads it as part of the attribute's name.
 */
export const lockedReference = (ref: string, lock: string): string => {
  const hash = ref.indexOf('#');
  const flake = hash < 0 ? ref : ref.slice(0, hash);
  const attribute = hash < 0 ? '' : ref.slice(hash);
  return `${flake}${flake.includes('?') ? '&' : '?'}narHash=${encodeURIComponent(lock)}${attribute}`;
};

type Built = { readonly out: string } | { readonly sentence: string };
/** One build of one locked flake: `result` is absent while it runs. A slot nobody holds any more (forgotten, replaced) is ignored when it ends. */
interface Slot {
  result?: Built;
}

/**
 * Builds a tool's flake with `nix build` (never `nix search`) and answers the path of a program in its `bin/`. Builds happen in the
 * BACKGROUND, one per locked flake however many installs name it ({@link prepare}, at an install and at boot); a run never waits for
 * one (a request held past the listener's idle timeout is reset), so {@link locate} answers what is there now. A built path is
 * remembered for as long as the daemon runs; a failed build is told once and started again.
 */
export class NixPrograms implements ToolPrograms {
  readonly #slots = new Map<string, Slot>();

  constructor(private readonly spawn: Pick<SpawnPort, 'run'>) {}

  prepare(flake: ToolFlake): void {
    const slot = this.#slots.get(keyOf(flake));
    if (slot === undefined || (slot.result !== undefined && 'sentence' in slot.result)) this.#start(flake);
  }

  locate(flake: ToolFlake, name: string): ProgramLocated {
    const slot = this.#slots.get(keyOf(flake));
    if (slot === undefined) {
      this.#start(flake);
      return { ok: false, state: 'building' };
    }
    if (slot.result === undefined) return { ok: false, state: 'building' };
    if ('sentence' in slot.result) {
      // Told once, then tried again: the next run finds it building, then built.
      this.#start(flake);
      return { ok: false, state: 'failed', sentence: slot.result.sentence };
    }
    return { ok: true, path: `${slot.result.out}/bin/${name}` };
  }

  forget(flake: ToolFlake): void {
    this.#slots.delete(keyOf(flake));
  }

  #start(flake: ToolFlake): void {
    const slot: Slot = {};
    this.#slots.set(keyOf(flake), slot);
    void this.#build(lockedReference(flake.ref, flake.lock)).then(built => {
      slot.result = built;
    });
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
    return { sentence: `its flake did not build${said === '' ? '' : ` (nix said: ${said})`}` };
  }
}

const keyOf = (flake: ToolFlake): string => `${flake.ref}\0${flake.lock}`;
