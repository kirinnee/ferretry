import type { FencedPath, KernelPorts } from '@ferretry/kernel/contract';
import { installedPinnedProgram, installPinnedProgram } from '@ferretry/core-ferrets/contract';
import type { PinnedInstaller } from '../lib/runtimes-kit/installer.ts';
import { CLAUDE_MEMBER, CLAUDE_PROGRAM, CLAUDE_VERSION } from '../lib/release.ts';
import { claudeWordsKit } from '../lib/runtimes-kit/words.ts';
import { probe } from './update-ports.ts';

const megabytes = (bytes: number): number => Math.round(bytes / 1_000_000);

const VERSION_FOLDER = /^\d+\.\d+\.\d+$/u;

/** Newest first, by the numbers in the folder names (`2.1.9` is older than `2.1.300`). */
const newestFirst = (left: string, right: string): number => {
  const [a, b] = [left, right].map(version => version.split('.').map(Number));
  for (const index of [0, 1, 2]) if (a?.[index] !== b?.[index]) return (b?.[index] ?? 0) - (a?.[index] ?? 0);
  return 0;
};

/**
 * The pinned Claude Code release, installed and found without npm, Node or any vendor script: the platform tarball comes from
 * the npm registry, its size and SHA-256 are checked before `tar` starts (`installPinnedProgram`), and a copy is promoted only
 * when it prints EXACTLY the pinned version, so a musl host or a wrong CPU is refused and never found afterwards.
 *
 * A pin bump moves the install to a new version folder. So that an update never leaves Claude "not installed", a copy an
 * earlier Ferretry installed (already size- and SHA-checked then) stays in use until the new pin is on disk; the first lookup
 * that sees only an earlier copy reinstalls the NEW pin once in the background, and removes the earlier folders when it
 * succeeds. A lookup on a machine that never installed anything downloads nothing.
 */
export function pinnedClaude(
  kernel: Pick<KernelPorts, 'fetch' | 'roots' | 'spawn'>,
  install: typeof installPinnedProgram = installPinnedProgram,
): {
  readonly version: string;
  /** The copy to launch: the current pin when it prints exactly the pinned version, else a working earlier copy (and the new pin is fetched). */
  readonly located: () => Promise<string | undefined>;
  /** Settles when the background reinstall that a lookup started has ended (a test and shutdown hook; never throws). */
  readonly refreshed: () => Promise<void>;
  readonly installer: PinnedInstaller;
} {
  const version = probe(kernel.spawn).version;
  // Asked for on first use, never at build: a host that builds this half without the `downloads` root (a test, a plugin set) still builds.
  const downloads = () => kernel.roots.root('downloads');
  const printsPinned = async (path: string): Promise<boolean> => {
    const answer = await version(path);
    return answer.state === 'ok' && answer.version === CLAUDE_VERSION;
  };
  const at = (relative: string): FencedPath | undefined => {
    const resolved = downloads().resolve(relative);
    return resolved.ok ? resolved.value : undefined;
  };
  /** The version folders an earlier pin left, newest first, that still hold the program. A stat per folder, nothing started. */
  const earlier = async (): Promise<readonly { readonly folder: string; readonly path: string }[]> => {
    const root = at(CLAUDE_PROGRAM.key);
    if (root === undefined) return [];
    const names = await downloads()
      .list(root)
      .catch(() => [] as readonly string[]);
    const found: { folder: string; path: string }[] = [];
    for (const name of names
      .filter(entry => VERSION_FOLDER.test(entry) && entry !== CLAUDE_VERSION)
      .toSorted(newestFirst)) {
      const path = at(`${CLAUDE_PROGRAM.key}/${name}/${CLAUDE_MEMBER}`);
      if (
        path !== undefined &&
        (
          await downloads()
            .lstat(path)
            .catch(() => undefined)
        )?.kind === 'file'
      )
        found.push({ folder: name, path });
    }
    return found;
  };
  const installedAny = async (): Promise<string | undefined> =>
    (await installedPinnedProgram(kernel, CLAUDE_PROGRAM)) ?? (await earlier())[0]?.path;
  const largest = Math.max(...CLAUDE_PROGRAM.releases.map(release => release.bytes));
  const installer: PinnedInstaller = {
    command: `download Claude Code ${CLAUDE_VERSION} from registry.npmjs.org (up to ${String(megabytes(largest))} MB; size and SHA-256 are checked first; npm and Node never run)`,
    // The package name is the plugin's own (`words.ts`); the version is the pin, so the by-hand install is the one we verified.
    manualCommand: `npm install -g ${claudeWordsKit.install?.npm ?? '@anthropic-ai/claude-code'}@${CLAUDE_VERSION}`,
    run: async () => {
      // A program that does not print exactly the pinned version is checked as a CANDIDATE and never promoted to the path
      // discovery reads, so an earlier install survives and nothing wrong is found later.
      const done = await install(kernel, CLAUDE_PROGRAM, {
        accept: printsPinned,
        refusal: `The pinned Claude Code ${CLAUDE_VERSION} does not run on this machine.`,
      });
      return done.installed ? { installed: true } : { installed: false, reason: done.sentence };
    },
    installed: installedAny,
  };
  let refreshing: Promise<void> | undefined;
  /** One reinstall of the new pin per daemon run; an expected failure keeps the earlier copy, an unexpected one is swallowed here. */
  const refresh = (): void => {
    refreshing ??= (async () => {
      const done = await installer.run().catch(() => ({ installed: false }));
      if (!done.installed) return;
      for (const { folder } of await earlier()) {
        const gone = at(`${CLAUDE_PROGRAM.key}/${folder}`);
        if (gone !== undefined)
          await downloads()
            .remove(gone)
            .catch(() => undefined);
      }
    })();
  };
  return {
    version: CLAUDE_VERSION,
    located: async () => {
      const current = await installedPinnedProgram(kernel, CLAUDE_PROGRAM);
      if (current !== undefined && (await printsPinned(current))) return current;
      const previous = (await earlier())[0]?.path;
      if (previous === undefined) return undefined;
      refresh();
      return (await version(previous)).state === 'ok' ? previous : undefined;
    },
    refreshed: async () => {
      await refreshing;
    },
    installer,
  };
}
