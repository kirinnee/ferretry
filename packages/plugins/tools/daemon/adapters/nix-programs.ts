import { milliseconds } from '@ferretry/std';
import type { SpawnPort } from '@ferretry/kernel/contract';
import type { FlakeState, ProgramLocated, ToolFlake, ToolPrograms } from '../lib/ports.ts';

/** A cold build can take a long while (the design measured 30 minutes for a tool list); it runs in the background, never inside a request. */
const BUILD_TIMEOUT_MS = 20 * 60_000;
/** What `nix build --print-out-paths` prints: one absolute path (a store path), no space or control character. */
const OUT_PATH = /^\/[^\s\p{Cc}]+$/u;
const NO_NIX = 'Tools need Nix on this machine, and `nix` could not be started: install Nix, then run it again';
const MAX_NIX_SAYING = 300;
/** At most this many `nix build`s run at once; the rest wait their turn (a box with many tools must not start them all at boot). */
export const MAX_CONCURRENT_BUILDS = 3;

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
 * BACKGROUND, one per locked flake however many installs name it ({@link prepare}, at an install and at boot) and at most {@link MAX_CONCURRENT_BUILDS} at a time (the rest queue); a run never waits for
 * one (a request held past the listener's idle timeout is reset), so {@link locate} answers what is there now. A built path is
 * remembered for as long as the daemon runs; a failed build is told once and started again.
 */
export class NixPrograms implements ToolPrograms {
  readonly #slots = new Map<string, Slot>();
  /** The last failure of each flake that has not built since: a rebuild started by a run must not hide that the last one failed. */
  readonly #failed = new Map<string, string>();
  /** Builds waiting for one of the {@link MAX_CONCURRENT_BUILDS} places, oldest first. */
  readonly #waiting: (() => boolean)[] = [];
  #running = 0;

  readonly #flakes = new Map<string, ToolFlake>();

  constructor(
    private readonly spawn: Pick<SpawnPort, 'run'>,
    /** Keeps each build: a Nix GC root and a record. Without one a build is left to the next garbage collection. */
    private readonly kept?: {
      link(flake: ToolFlake): Promise<string>;
      built(flake: ToolFlake, out: string): Promise<void>;
      forgotten(flake: ToolFlake): void;
      settled?(flake: ToolFlake): void;
    },
  ) {}

  restore(flake: ToolFlake, out: string): void {
    this.#slots.set(keyOf(flake), { result: { out } });
    this.#failed.delete(keyOf(flake));
  }

  building(): readonly ToolFlake[] {
    return [...this.#slots].flatMap(([key, slot]) => {
      const flake = slot.result === undefined ? this.#flakes.get(key) : undefined;
      return flake === undefined ? [] : [flake];
    });
  }

  prepare(flake: ToolFlake, name: string): void {
    const slot = this.#slots.get(keyOf(flake));
    if (slot === undefined || (slot.result !== undefined && 'sentence' in slot.result)) this.#start(flake, name);
  }

  locate(flake: ToolFlake, name: string, primary: string = name): ProgramLocated {
    const slot = this.#slots.get(keyOf(flake));
    if (slot === undefined) {
      this.#start(flake, primary);
      return { ok: false, state: 'building' };
    }
    if (slot.result === undefined) return { ok: false, state: 'building' };
    if ('sentence' in slot.result) {
      // Told once, then tried again: the next run finds it building, then built.
      this.#start(flake, primary);
      return { ok: false, state: 'failed', sentence: slot.result.sentence };
    }
    return { ok: true, path: `${slot.result.out}/bin/${name}` };
  }

  forget(flake: ToolFlake): void {
    this.#slots.delete(keyOf(flake));
    this.kept?.forgotten(flake);
  }

  async forgetMissing(flake: ToolFlake): Promise<boolean> {
    const slot = this.#slots.get(keyOf(flake));
    if (slot?.result === undefined || !('out' in slot.result)) return false;
    let missing: boolean;
    try {
      const checked = await this.spawn.run('test', ['!', '-e', slot.result.out], {
        sealed: true,
        timeout: milliseconds(10_000),
      });
      missing = checked.exitCode === 0;
    } catch {
      return false;
    }
    if (!missing || this.#slots.get(keyOf(flake)) !== slot) return false;
    this.forget(flake);
    return true;
  }

  state(flake: ToolFlake): FlakeState {
    const slot = this.#slots.get(keyOf(flake));
    if (slot?.result !== undefined && 'out' in slot.result) return { state: 'ready' };
    const sentence = this.#failed.get(keyOf(flake));
    if (sentence !== undefined) return { state: 'failed', sentence };
    return { state: slot === undefined ? 'unknown' : 'building' };
  }

  #start(flake: ToolFlake, name: string): void {
    const slot: Slot = {};
    this.#slots.set(keyOf(flake), slot);
    const key = keyOf(flake);
    this.#flakes.set(key, flake);
    this.#waiting.push(() => {
      // Forgotten or replaced while it waited: nobody holds this slot, so it is not built.
      if (this.#slots.get(key) !== slot) return false;
      void this.#build(flake, name).then(built => {
        slot.result = built;
        if ('out' in built) this.#failed.delete(key);
        else this.#failed.set(key, built.sentence);
        this.#running -= 1;
        this.#drain();
        this.kept?.settled?.(flake);
      });
      return true;
    });
    this.#drain();
  }

  /** Starts waiting builds while there is a place for them. */
  #drain(): void {
    while (this.#running < MAX_CONCURRENT_BUILDS) {
      const begin = this.#waiting.shift();
      if (begin === undefined) return;
      if (begin()) this.#running += 1;
    }
  }

  /** A build is ready only once it is kept, so a crash never leaves a program in use that a collection may take. */
  async #build(flake: ToolFlake, name: string): Promise<Built> {
    let link: string | undefined;
    try {
      // No tick is spent when there is nothing to keep: the build starts with the call.
      if (this.kept !== undefined) link = await this.kept.link(flake);
    } catch {
      return { sentence: 'its built program could not be kept: the folder of built tools cannot be used' };
    }
    const done = await this.#nixBuild(lockedReference(flake.ref, flake.lock), link, name);
    if ('out' in done) {
      try {
        await this.kept?.built(flake, done.out);
      } catch {
        return { sentence: 'its built program could not be recorded; it is built again on the next run' };
      }
    }
    return done;
  }

  async #executable(path: string): Promise<boolean> {
    try {
      const checked = await this.spawn.run('test', ['-f', path, '-a', '-x', path], {
        sealed: true,
        timeout: milliseconds(10_000),
      });
      return checked.exitCode === 0;
    } catch {
      return false;
    }
  }

  async #nixBuild(reference: string, link: string | undefined, name: string): Promise<Built> {
    let built: Awaited<ReturnType<SpawnPort['run']>>;
    try {
      built = await this.spawn.run(
        'nix',
        [
          'build',
          ...(link === undefined ? ['--no-link'] : ['--out-link', link]),
          '--print-out-paths',
          '--extra-experimental-features',
          'nix-command flakes',
          reference,
        ],
        { sealed: true, timeout: milliseconds(BUILD_TIMEOUT_MS) },
      );
    } catch {
      return { sentence: NO_NIX };
    }
    const outputs = built.stdout
      .split('\n')
      .map(line => line.trim())
      .filter(line => OUT_PATH.test(line));
    if (built.exitCode === 0 && outputs.length > 0) {
      let out: string | undefined;
      for (const output of outputs) {
        if (await this.#executable(`${output}/bin/${name}`)) {
          out = output;
          break;
        }
      }
      if (out === undefined) return { sentence: `its built outputs contain no executable bin/${name}` };
      // Nix roots every output during the build. Its primary link may point at a manual, so point the same
      // registered indirect root at the executable output before recording that path. A store path already present
      // is only realised offline; no derivation is built again and no network is used.
      if (link !== undefined) {
        try {
          const rooted = await this.spawn.run(
            'nix',
            ['build', '--offline', '--out-link', link, '--extra-experimental-features', 'nix-command flakes', out],
            {
              sealed: true,
              timeout: milliseconds(10_000),
            },
          );
          if (rooted.exitCode !== 0) throw new Error('root refused');
        } catch {
          return { sentence: 'its built program could not be kept: the GC root could not point to its program' };
        }
      }
      return { out };
    }
    const said = built.stderr.trim().split('\n').at(-1)?.slice(0, MAX_NIX_SAYING) ?? '';
    return { sentence: `its flake did not build${said === '' ? '' : ` (nix said: ${said})`}` };
  }
}

const keyOf = (flake: ToolFlake): string => `${flake.ref}\0${flake.lock}`;
