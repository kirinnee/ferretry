import type { GitAccountId } from '../../contract/index.ts';

/** What the boot needs: each part is one step of bringing the agents back after a restart. */
export interface BootPorts {
  /** The accounts whose own GPG signing key is kept on this machine. */
  readonly gpgAccounts: () => Promise<readonly GitAccountId[]>;
  /** Ends agents an earlier unclean death left behind. */
  readonly sweepLeftovers: () => Promise<unknown>;
  /** Brings each project key's agent and signing socket back. */
  readonly warmKeys: () => Promise<void>;
  /** Brings each account GPG key's signing socket back; calls `failed` with the account it could not. */
  readonly warmGpg: (ids: readonly GitAccountId[], failed: (id: GitAccountId) => void) => Promise<void>;
  readonly warn: (
    message: string,
    context?: Readonly<Record<string, string | number | boolean | null | undefined>>,
  ) => void;
}

/**
 * The boot that brings the agents back at the paths a ferret that outlived the restart still holds. The caller starts it
 * ALWAYS and hands the promise to whoever wants to watch it: it must never be an argument of an optional call, which is
 * not evaluated when nobody is watching. Never rejects.
 */
export function bootGitAccounts(ports: BootPorts): Promise<void> {
  return (async () => {
    const gpg = await ports.gpgAccounts();
    // Leftover agents first, so a warmed agent never meets (or is mistaken for) one an earlier run left behind.
    await ports.sweepLeftovers();
    await ports.warmKeys();
    await ports.warmGpg(gpg, account =>
      ports.warn('git-accounts: an account GPG key was not brought back at boot', { account }),
    );
  })().catch(() => ports.warn('git-accounts: the project keys were not brought back at boot'));
}
