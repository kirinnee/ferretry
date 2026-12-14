/** Repository identities, compared without case or the optional .git suffix. No URL credentials are kept. */
const REPOSITORY = /^\/?([A-Za-z0-9_-][A-Za-z0-9._-]{0,99})\/([A-Za-z0-9_-][A-Za-z0-9._-]{0,99})$/u;

export function repositoryPath(path: string): string | undefined {
  if (/\p{Cc}/u.test(path)) return undefined;
  const match = REPOSITORY.exec(path.replace(/\.git$/iu, ''));
  return match === null ? undefined : `${match[1]}/${match[2]}`.toLowerCase();
}

/** Projects stores a scrubbed HTTPS address; SSH forms are also accepted for an already rewritten git remote. */
export function remoteRepository(remote: string | undefined, host: string): string | undefined {
  if (remote === undefined) return undefined;
  const scp = /^(?:git@)?([A-Za-z0-9.-]+):(.+)$/u.exec(remote);
  if (scp !== null && scp[1]?.toLowerCase() === host.toLowerCase()) return repositoryPath(scp[2] ?? '');
  const url = /^(?:https:\/\/|ssh:\/\/(?:git@)?)([A-Za-z0-9.-]+)(?::[0-9]+)?\/(.+)$/u.exec(remote);
  return url !== null && url[1]?.toLowerCase() === host.toLowerCase() ? repositoryPath(url[2] ?? '') : undefined;
}
