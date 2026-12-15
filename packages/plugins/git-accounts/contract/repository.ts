/** Repository identities compared without case. Only Git transport paths have an optional .git suffix. */
const REPOSITORY = /^\/?([A-Za-z0-9._-]{1,100})\/([A-Za-z0-9._-]{1,100})$/u;

export function repositoryPath(path: string, gitSuffix = false): string | undefined {
  if (/\p{Cc}/u.test(path)) return undefined;
  const match = REPOSITORY.exec(gitSuffix ? path.replace(/\.git$/iu, '') : path);
  if (match === null || [match[1], match[2]].some(part => part === '.' || part === '..')) return undefined;
  return `${match[1]}/${match[2]}`.toLowerCase();
}

/** Projects' HTTPS records already omit the transport suffix. Preserve a literal .git in the repo's actual name. */
export function remoteRepository(remote: string | undefined, host: string): string | undefined {
  if (remote === undefined) return undefined;
  const scp = /^(?:git@)?([A-Za-z0-9.-]+):(.+)$/u.exec(remote);
  if (scp !== null && scp[1]?.toLowerCase() === host.toLowerCase()) return repositoryPath(scp[2] ?? '', true);
  const url = /^(https:\/\/|ssh:\/\/(?:git@)?)([A-Za-z0-9.-]+)(?::[0-9]+)?\/(.+)$/u.exec(remote);
  return url !== null && url[2]?.toLowerCase() === host.toLowerCase()
    ? repositoryPath(url[3] ?? '', remote.startsWith('ssh://'))
    : undefined;
}
