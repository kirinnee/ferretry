import type { PinnedRelease } from '@ferretry/core-ferrets/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { installPinnedCodex, pinnedCodexPath } from '../pinned.ts';
import { CODEX_RELEASES, CODEX_VERSION } from '../release.ts';

/**
 * What Codex hands Runtimes so ticking Codex installs it when nothing here runs it: Ferretry's own pinned copy
 * (`../pinned.ts`), used when no package manager can (a fresh machine, or an npm that cannot write where it installs).
 * The shape is the kit's `installer` member, declared here until Runtimes' contract carries it.
 */
export interface CodexInstallerKit {
  readonly installer: {
    /** One sentence: what is installed, from where and how big. */
    readonly command: string;
    /** Never throws on an expected failure. */
    readonly run: () => Promise<{ readonly installed: boolean; readonly reason?: string }>;
    /** The pinned program's path when it is on disk. A look at the disk: nothing is run. */
    readonly installed: () => Promise<string | undefined>;
  };
}

/** The tree is about 410 MB on disk and about 150 MB to download; the sentence says the bigger one, as dsh's does. */
const SIZE_MB = 410;

/** What a person can run themselves when the pinned install fails and no package manager did it. */
const YOURSELF = `Install it yourself: npm install -g @openai/codex@${CODEX_VERSION}`;

/**
 * @param version What `--version` of the program at that path says (its bare version), or `undefined` when it does not run.
 * @param releases The pinned releases; the real ones unless a test brings smaller ones.
 */
export function codexInstallKit(
  kernel: Pick<KernelPorts, 'fetch' | 'roots' | 'spawn'>,
  version: (path: string) => Promise<string | undefined>,
  releases: readonly PinnedRelease[] = CODEX_RELEASES,
): CodexInstallerKit {
  return {
    installer: {
      command: `download Codex ${CODEX_VERSION} from registry.npmjs.org (about ${SIZE_MB} MB on disk; size and SHA-256 are checked first; npm and Node never run)`,
      run: async () => {
        const refusal = `The pinned Codex ${CODEX_VERSION} does not run on this machine.`;
        try {
          const done = await installPinnedCodex(
            kernel,
            { accept: async candidate => (await version(candidate)) === CODEX_VERSION, refusal },
            releases,
          );
          return done.installed ? { installed: true } : { installed: false, reason: `${done.sentence} ${YOURSELF}` };
        } catch {
          return { installed: false, reason: `Codex ${CODEX_VERSION} could not be installed. ${YOURSELF}` };
        }
      },
      installed: async () => await pinnedCodexPath(kernel),
    },
  };
}
