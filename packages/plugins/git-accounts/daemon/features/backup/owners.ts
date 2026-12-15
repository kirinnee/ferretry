/**
 * Which GitHub owner a project's backup belongs under. A project is kept under the owner of each of its repositories that the
 * account acts for (the account's own login, or an organisation); a project with no GitHub remote of its own is kept under
 * the account's login. Pure.
 */
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import type { GitAccount } from '../../../contract/index.ts';

/** `<owner>` of `https://github.com/<owner>/<name>`; anything else (another host, no owner) is `undefined`. */
function remoteOwner(remote: string | undefined): string | undefined {
  if (remote === undefined || !URL.canParse(remote)) return undefined;
  const url = new URL(remote);
  if (url.hostname !== 'github.com') return undefined;
  const owner = url.pathname.split('/').filter(Boolean)[0];
  return owner !== undefined && /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/u.test(owner) ? owner : undefined;
}

/** The owners (lowercase → as written) this project is backed up under through this account. Empty: the project is not this account's. */
export function projectOwners(project: ProjectInfo, account: GitAccount): ReadonlyMap<string, string> {
  const owners = new Map<string, string>();
  const first = project.accounts?.[0];
  const repos = project.repos ?? [];
  const mine = repos.filter(repo => (repo.account ?? first) === account.id);
  for (const repo of mine) {
    const owner = remoteOwner(repo.remote);
    if (owner !== undefined && !owners.has(owner.toLowerCase())) owners.set(owner.toLowerCase(), owner);
  }
  const linked = (project.accounts ?? []).includes(account.id) || mine.length > 0;
  if (owners.size === 0 && linked) owners.set(account.login.toLowerCase(), account.login);
  return owners;
}
