/**
 * THE ACCOUNT ROWS THE VAULT'S "COPY TO ANOTHER MACHINE" PANEL LISTS (`vault.copy-accounts`, the Vault's contract).
 *
 * The Vault owns the copy and never imports Accounts, so the rows come through the app hook the Vault offers and this plugin
 * provides, over its own client. Names and facts only: a handle, the title a person reads, whether this machine makes the
 * account's 2FA codes, and, for an account a copy never carries, why. A Git account is not an account of this store (its token
 * and keys are Git accounts'), and an SSH key account's private key never leaves the machine that holds it: both are listed so
 * the person sees them, and cannot be ticked.
 */
import { type CopyAccountRow, VAULT_COPY_ACCOUNTS_HOOK } from '@ferretry/core-vault/contract';
import type { AccountList } from '../../contract/routes/index.ts';
import type { GitAccountsView } from '../../contract/git-view.ts';
import { accountTitle } from './accounts-screen.ts';
import { gitTitle } from './git-accounts.ts';

/** The hook's name, given by the Vault's contract: this half provides it under `shell.hooks`. */
export const COPY_ACCOUNTS_HOOK = VAULT_COPY_ACCOUNTS_HOOK;

/** The rows, accounts first (by title) and then the Git accounts. `git` is `undefined` or unavailable when Git accounts is off. */
export function copyAccountRows(list: AccountList, git: GitAccountsView | undefined): readonly CopyAccountRow[] {
  const accounts: readonly CopyAccountRow[] = [...list.accounts]
    .sort((left, right) => accountTitle(left).localeCompare(accountTitle(right)))
    .map(account => ({
      id: account.id,
      title: accountTitle(account),
      seed: account.factors.some(key => key.automatic),
      ...(account.kind === 'ssh-key' || account.ssh !== undefined ? { blocked: 'ssh-key' as const } : {}),
    }));
  const gits: readonly CopyAccountRow[] =
    git === undefined || !git.available
      ? []
      : git.accounts.map(account => ({
          id: account.id,
          title: gitTitle(account),
          seed: false,
          blocked: 'git-account' as const,
        }));
  return [...accounts, ...gits];
}
