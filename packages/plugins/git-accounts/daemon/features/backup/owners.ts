/**
 * Which GitHub owner a project's backup belongs under, and WHICH PART of the project goes there (owner Q6: one backup per
 * account/org; nothing of another owner's lands in this owner's repository). Pure.
 *
 * A project is kept under the owner of each of its repositories that the account acts for (the account's own login, or an
 * organisation). Under an owner it is kept as a VIEW: only the repositories owned there, and only this account's link. A
 * repository owned somewhere else, or acted for by another account, never appears in the view. A repository with no GitHub
 * remote of its own is kept under the account's login only. A project's extra repositories carry no owner, so they are
 * kept only when the project sits under exactly one owner.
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

/** One project as one owner's backup sees it: the owner as written, and the project cut down to what belongs there. */
export interface OwnerView {
  readonly owner: string;
  readonly project: ProjectInfo;
}

/**
 * The owners (lowercase → view) this project is backed up under through this account. Empty: the project is not this account's.
 * Fails closed: what cannot be placed under an owner is left out of every view that is not the account's own login.
 */
export function projectViews(project: ProjectInfo, account: GitAccount): ReadonlyMap<string, OwnerView> {
  const first = project.accounts?.[0];
  const repos = project.repos ?? [];
  const mine = repos.filter(repo => (repo.account ?? first) === account.id);
  const linked = (project.accounts ?? []).includes(account.id) || mine.length > 0;
  const byOwner = new Map<string, { owner: string; repos: typeof repos }>();
  const place = (owner: string, repo: (typeof repos)[number] | undefined) => {
    const held = byOwner.get(owner.toLowerCase()) ?? { owner, repos: [] };
    byOwner.set(owner.toLowerCase(), {
      owner: held.owner,
      repos: repo === undefined ? held.repos : [...held.repos, repo],
    });
  };
  const owned = mine.filter(repo => remoteOwner(repo.remote) !== undefined);
  const ownerless = mine.filter(repo => remoteOwner(repo.remote) === undefined);
  for (const repo of owned) place(remoteOwner(repo.remote) as string, repo);
  // A repository with no GitHub owner of its own follows the project's only owner; with none it is the account's login's;
  // with several it is ambiguous, so it is kept under none of them.
  if (byOwner.size === 0) for (const repo of ownerless) place(account.login, repo);
  else if (byOwner.size === 1) for (const repo of ownerless) place([...byOwner.values()][0]?.owner as string, repo);
  if (byOwner.size === 0 && linked) place(account.login, undefined);
  const single = byOwner.size === 1;
  const views = new Map<string, OwnerView>();
  for (const [key, held] of byOwner) {
    const { repos: _all, accounts: _linked, extraRepos: _extra, ...rest } = project;
    views.set(key, {
      owner: held.owner,
      project: {
        ...rest,
        accounts: [account.id],
        ...(held.repos.length === 0 ? {} : { repos: [...held.repos] }),
        ...(single && (project.extraRepos?.length ?? 0) > 0 ? { extraRepos: project.extraRepos } : {}),
      },
    });
  }
  return views;
}
