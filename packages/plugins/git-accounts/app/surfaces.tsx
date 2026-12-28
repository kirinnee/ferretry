import { AccountsSurface } from './features/accounts/accounts-surface.tsx';
import { GhPage } from './features/github/gh-page.tsx';
import type { GitAccountsClient } from './shell.tsx';

/** Settings › ‹machine› › GitHub accounts, bound to that machine's client. */
export function accountsTab(client: GitAccountsClient) {
  return function AccountsTab() {
    return <AccountsSurface client={client} />;
  };
}

/** Settings › ‹machine› › GitHub: what ferrets may do on GitHub, bound to that machine's client. */
export function githubTab(client: GitAccountsClient) {
  return function GithubTab() {
    return <GhPage client={client} />;
  };
}
