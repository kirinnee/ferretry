import type { KernelPorts } from '@ferretry/kernel/contract';
import { installedPinnedProgram, installPinnedProgram } from '@ferretry/core-ferrets/contract';
import type { PinnedInstaller } from '../lib/runtimes-kit/installer.ts';
import { CLAUDE_PROGRAM, CLAUDE_VERSION } from '../lib/release.ts';
import { probe } from './update-ports.ts';

const megabytes = (bytes: number): number => Math.round(bytes / 1_000_000);

/**
 * The pinned Claude Code release, installed and found without npm, Node or any vendor script: the platform tarball comes from
 * the npm registry, its size and SHA-256 are checked before `tar` starts (`installPinnedProgram`), and a copy is promoted only
 * when it prints EXACTLY the pinned version, so a musl host or a wrong CPU is refused and never found afterwards.
 */
export function pinnedClaude(
  kernel: Pick<KernelPorts, 'fetch' | 'roots' | 'spawn'>,
  install: typeof installPinnedProgram = installPinnedProgram,
): {
  readonly version: string;
  /** The pinned copy's path when it is on disk and prints exactly the pinned version. */
  readonly located: () => Promise<string | undefined>;
  readonly installer: PinnedInstaller;
} {
  const version = probe(kernel.spawn).version;
  const printsPinned = async (path: string): Promise<boolean> => {
    const answer = await version(path);
    return answer.state === 'ok' && answer.version === CLAUDE_VERSION;
  };
  const largest = Math.max(...CLAUDE_PROGRAM.releases.map(release => release.bytes));
  return {
    version: CLAUDE_VERSION,
    located: async () => {
      const path = await installedPinnedProgram(kernel, CLAUDE_PROGRAM);
      return path !== undefined && (await printsPinned(path)) ? path : undefined;
    },
    installer: {
      command: `download Claude Code ${CLAUDE_VERSION} from registry.npmjs.org (up to ${String(megabytes(largest))} MB; size and SHA-256 are checked first; npm and Node never run)`,
      run: async () => {
        // A program that does not print exactly the pinned version is checked as a CANDIDATE and never promoted to the path
        // discovery reads, so an earlier install survives and nothing wrong is found later.
        const done = await install(kernel, CLAUDE_PROGRAM, {
          accept: printsPinned,
          refusal: `The pinned Claude Code ${CLAUDE_VERSION} does not run on this machine.`,
        });
        return done.installed ? { installed: true } : { installed: false, reason: done.sentence };
      },
      installed: async () => await installedPinnedProgram(kernel, CLAUDE_PROGRAM),
    },
  };
}
