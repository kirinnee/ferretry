/**
 * THE GIT ACCOUNTS ON THE ACCOUNTS LIST, AS DECISIONS (W4-5). Pure; nothing here holds a value: the wire carries public
 * facts only (a token's presence and scopes, a public key line, a fingerprint).
 */
import type { GitAccountsView, GitViewAccount } from '../../contract/git-view.ts';
import type { ListFilter } from './account-organise.ts';

/** Where Git accounts' own screen is: reconnect, remove, backup and the signing key stay its actions. */
export const GIT_ACCOUNTS_PLUGIN = 'git-accounts';
export const GIT_ACCOUNTS_TAB = 'accounts';

/** Said in place of the account switch: a project's link IS the governance of a Git account today. */
export const GIT_SWITCH_WORDS = 'Used by projects linked to this account';
export const GIT_SWITCH_DETAIL =
  'A Git account is not switched here. A ferret uses it only inside a project that is linked to it, and only through git and gh: it never sees the token or a private key.';

/** Said as the tooltip of the archive button that is not offered. */
export const GIT_ARCHIVE_WORDS =
  'Not offered: archiving would hide this account from every project linked to it and silently break their pushes. Remove it from its own screen instead.';

/** The daemon a page is for: the app serves one daemon's screens under `/d/<daemon>`. */
export const daemonOf = (pathname: string): string | null => {
  const match = /^\/d\/([^/]+)/u.exec(pathname);
  if (match?.[1] === undefined) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
};

/** "GitHub · octo": how a row names a Git account. */
export const gitTitle = (account: Pick<GitViewAccount, 'login' | 'provider'>): string => `GitHub · ${account.login}`;

/** The token in words: connected, and what it may do. Never a value. */
export function tokenWords(account: Pick<GitViewAccount, 'token' | 'needsReconnect'>): string {
  if (account.needsReconnect === true) return 'token no longer accepted: reconnect';
  const scopes = account.token.scopes.length === 0 ? 'no scopes' : `scopes ${account.token.scopes.join(', ')}`;
  return `token connected, ${scopes}`;
}

/** The row's second line: the token and how many project keys. */
export function gitLine(account: GitViewAccount): string {
  const keys = account.projectKeys.length;
  return `${tokenWords(account)} · ${String(keys)} project key${keys === 1 ? '' : 's'}`;
}

/** The signing key in words. */
export function signingWords(account: Pick<GitViewAccount, 'signing'>): string {
  if (account.signing === undefined) return 'Commits are signed with each project’s own SSH key.';
  return account.signing.kind === 'gpg'
    ? 'Commits are signed with this account’s OpenPGP key.'
    : 'Commits are signed with this account’s SSH key.';
}

/** Git accounts a search and a filter show: only under All (never Favourites or Archived), by the tag "git", or by words. */
export function visibleGitAccounts(git: GitAccountsView | undefined, filter: ListFilter): readonly GitViewAccount[] {
  if (git === undefined || filter.view !== 'all') return [];
  if (filter.tag !== undefined && filter.tag !== 'git') return [];
  const words = filter.query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  return git.accounts.filter(account => {
    const haystack = [
      'git',
      'github',
      'api key',
      account.login,
      account.name ?? '',
      account.host,
      ...account.projectKeys.map(key => key.projectName),
    ]
      .join('\n')
      .toLowerCase();
    return words.every(word => haystack.includes(word));
  });
}
