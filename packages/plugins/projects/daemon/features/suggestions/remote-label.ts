import { parseGitRemote, remoteUrlOfConfig } from '../repos/remote.ts';

/**
 * What a suggestion says of a remote: `host/owner/name`. The address as written is NEVER kept or said: an
 * `https://user:token@host/...` remote carries a credential, and the answer is listed to every caller.
 */
export function remoteLabel(url: string | undefined): string | undefined {
  const parsed = url === undefined ? null : parseGitRemote(url);
  return parsed === null ? undefined : `${parsed.host}/${parsed.repo}`;
}

/** {@link remoteLabel} of the remote a `.git/config` text names. */
export const remoteLabelOfConfig = (config: string | undefined): string | undefined =>
  config === undefined ? undefined : remoteLabel(remoteUrlOfConfig(config));
