import type { SpawnPort } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import type { TmuxCommandPort } from '../../lib/tmux/contracts.ts';
import { parseTmuxVersion, type TmuxVersion } from '../../lib/tmux/version.ts';
import { boundedSpawn } from './bounded.ts';
import { TMUX_PROGRAM } from './kernel-tmux-process.ts';
import type { ProgramLocator } from './tmux-availability-check.ts';
import { fileTimeMs } from './tmux-file-time.ts';
import { DEFAULT_RELEASE_TIMEOUT_MS, TmuxReleaseReader } from './tmux-release-reader.ts';

/** The oldest tmux a ferret can run on: its session workers attach with `attach-session -f ignore-size`, new in 3.2. */
const OLDEST_RELEASE = { major: 3, minor: 2 } as const;

/** The first words, said in the app and in `fy` exactly as they are. */
const MISSING =
  'tmux is missing on this computer, and no ferret can start without it. Settings, Computer tools installs it';

/** What {@link tmuxUnavailable} asks of the computer. Every part is a lookup or one bounded `tmux -V`; nothing else is run. */
export interface TmuxUnavailableDeps {
  /** The ONE resolver the launch of tmux uses (`kernel.paths.which`): a lookup, nothing is run. */
  readonly locate: ProgramLocator;
  /** What the tmux at this path prints for `-V` (bounded, killed at its limit), or nothing when it cannot be read. */
  readonly release: (path: string) => Promise<string | undefined>;
  /** When the file at this path was last changed (epoch ms), or nothing when it cannot be looked at. */
  readonly changed: (path: string) => Promise<number | undefined>;
}

/**
 * The command a person can run in a terminal, by what the SAME resolver finds: apt, dnf, then Homebrew (no sudo on a Mac). A
 * computer that has Nix, or none of them, gets none: the sentence then ends after "installs it.".
 */
async function terminalLine(locate: ProgramLocator): Promise<string | undefined> {
  if ((await locate('nix')) !== undefined || (await locate('nix-env')) !== undefined) return undefined;
  if ((await locate('apt-get')) !== undefined) return 'sudo apt install tmux';
  if ((await locate('dnf')) !== undefined) return 'sudo dnf install tmux';
  if ((await locate('brew')) !== undefined) return 'brew install tmux';
  return undefined;
}

/** The sentence for a computer with no tmux at all. */
export async function tmuxMissingSentence(locate: ProgramLocator): Promise<string> {
  const line = await terminalLine(locate).catch(() => undefined);
  return line === undefined ? `${MISSING}.` : `${MISSING}, or in a terminal: ${line}`;
}

/** The sentence for a tmux that is there and older than a ferret can run on. */
export function tmuxTooOldSentence(release: string): string {
  return `The tmux on this computer is ${release}, and ferrets need 3.2 or newer. Install a newer one: a newer release of this system, or tmux built from source.`;
}

const tooOld = (version: TmuxVersion): boolean =>
  version.major < OLDEST_RELEASE.major ||
  (version.major === OLDEST_RELEASE.major && version.minor < OLDEST_RELEASE.minor);

/** What the daemon hands in: the kernel's lookup, spawn port and clock, and the one-shot tmux the release reader is built over. */
export interface TmuxUnavailableKernel {
  readonly paths: { which(name: string): Promise<string | undefined> };
  readonly spawn: SpawnPort;
  readonly clock: { after(delay: ReturnType<typeof milliseconds>, fn: () => void): () => void };
}

/** {@link tmuxUnavailable} wired to the kernel: the same lookup the launch uses, `tmux -V` through a spawn bounded at two seconds. */
export function tmuxUnavailableOn(
  kernel: TmuxUnavailableKernel,
  tmux: TmuxCommandPort,
): () => Promise<string | undefined> {
  return tmuxUnavailable({
    locate: async name => await kernel.paths.which(name),
    release: async path =>
      await new TmuxReleaseReader(
        boundedSpawn(kernel.spawn, DEFAULT_RELEASE_TIMEOUT_MS),
        path,
        tmux,
        (ms, fn) => kernel.clock.after(milliseconds(ms), fn),
        DEFAULT_RELEASE_TIMEOUT_MS,
      ).program(),
    changed: fileTimeMs,
  });
}

/**
 * `Runner.unavailable` of the tmux runner: why NO ferret can start on this computer right now, as one sentence, or nothing.
 *
 * Asked fresh every time (the lookup is cheap), so a tmux installed a minute later is found by the next start with no restart.
 * The one costly question, `tmux -V`, is remembered per path AND the file's change time: the same file is never asked twice, a
 * file replaced by an upgrade is. An answer that cannot be read is never remembered and never blocks (a computer that works is
 * not stopped by a question it could not answer). It searches exactly where the launch of tmux searches.
 */
export function tmuxUnavailable(deps: TmuxUnavailableDeps): () => Promise<string | undefined> {
  const known = new Map<string, { readonly changed: number; readonly version: TmuxVersion }>();
  return async () => {
    const path = await deps.locate(TMUX_PROGRAM);
    if (path === undefined) return await tmuxMissingSentence(deps.locate);
    const changed = await deps.changed(path);
    if (changed === undefined) return undefined;
    let version = known.get(path)?.changed === changed ? known.get(path)?.version : undefined;
    if (version === undefined) {
      const text = await deps.release(path);
      version = text === undefined ? undefined : parseTmuxVersion(text);
      if (version === undefined) return undefined;
      known.set(path, { changed, version });
    }
    return tooOld(version) ? tmuxTooOldSentence(version.label) : undefined;
  };
}
