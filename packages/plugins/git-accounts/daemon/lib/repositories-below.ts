/** The repositories a folder was judged by, in words for a sentence: `acme/app as @octo, acme/api as @right`. */
import type { RepoBelow } from '@ferretry/plugin-projects/contract';
import type { GitAccount } from '../../contract/index.ts';
import { remoteRepository } from '../../contract/repository.ts';

/** More than this and the rest is counted: a sentence is read, not scrolled. */
const MOST = 10;

export function repositoriesBelow(below: readonly RepoBelow[], accounts: readonly GitAccount[]): string {
  const all = below.map(({ repo, account }) => {
    const known = accounts.find(each => each.id === account);
    // The scan's own path when the remote names no repository of the account's host: a name to go into all the same.
    const name = (remoteRepository(repo.remote, known?.host ?? 'github.com') ?? repo.path).replace(/\p{Cc}/gu, ' ');
    return `${name.slice(0, 80)} ${known === undefined ? 'with no account' : `as @${known.login}`}`;
  });
  // A repository two projects name with the same account is said once.
  const words = [...new Set(all)];
  const more = words.length - MOST;
  return [...words.slice(0, MOST), ...(more > 0 ? [`and ${String(more)} more`] : [])].join(', ');
}
