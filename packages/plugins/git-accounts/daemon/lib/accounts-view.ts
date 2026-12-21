/**
 * WHAT GIT ACCOUNTS TELLS ACCOUNTS (W4-5, `accounts.git-view`): each connected account's public facts, so the one list of
 * everything Ferretry signs in with can show it. The token and the private keys stay sealed where they are; this reads the
 * same records `GET /v1/git-accounts` and `GET /v1/git-accounts/project-keys` already answer and copies only public fields
 * into a NEW object, so a field added to a record later is never carried across by accident.
 */
import type { GitAccountsViewProvider, GitAccountsView } from '@ferretry/plugin-accounts/contract';
import { isGpgKey, type GitAccount, type GitProjectKey } from '../../contract/index.ts';

/** What the view reads: the account book's list and the keys Ferretry made, both public records. */
export interface AccountsViewSources {
  accounts(): Promise<readonly GitAccount[]>;
  projectKeys(): Promise<readonly GitProjectKey[]>;
}

/** One account, public fields only. */
function viewOf(account: GitAccount, keys: readonly GitProjectKey[]): GitAccountsView['accounts'][number] {
  const signing = account.keys.signing;
  const gpg = isGpgKey(signing);
  const signingFingerprint = gpg ? signing?.openpgpFingerprint : signing?.fingerprint;
  return {
    id: account.id,
    provider: account.provider,
    host: account.host,
    login: account.login,
    ...(account.name === undefined ? {} : { name: account.name }),
    connectedAt: account.createdAt,
    ...(account.connectedBy === undefined ? {} : { connectedBy: account.connectedBy }),
    ...(account.needsReconnect === undefined ? {} : { needsReconnect: account.needsReconnect }),
    token: { held: true, scopes: [...account.scopes] },
    ...(signing === undefined
      ? {}
      : {
          signing: {
            kind: gpg ? ('gpg' as const) : ('ssh' as const),
            ...(signingFingerprint === undefined ? {} : { fingerprint: signingFingerprint }),
          },
        }),
    projectKeys: keys
      .filter(key => key.accountId === account.id)
      .map(key => ({
        projectId: key.projectId,
        projectName: key.projectName,
        publicKey: key.publicKey,
        fingerprint: key.fingerprint,
        state: key.complete ? ('registered' as const) : ('incomplete' as const),
      })),
  };
}

/** The hook's value: read-only, a fresh answer on every call. */
export function gitAccountsView(sources: AccountsViewSources): GitAccountsViewProvider {
  return {
    async view(): Promise<GitAccountsView> {
      const [accounts, keys] = await Promise.all([sources.accounts(), sources.projectKeys()]);
      return { available: true, accounts: accounts.map(account => viewOf(account, keys)) };
    },
  };
}
