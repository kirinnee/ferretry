/**
 * Which repository a folder is (docs/mcp-scopes.md › Trust scopes › Which repository is this). Pure: what git said about the
 * folder in, an identity out.
 *
 * Two folders are the SAME repository when their `key` is equal. The key is the normalized origin (`host/owner/name`:
 * scheme, user, port, `.git` and letter case stripped) — so every worktree of one clone and a second clone of the same
 * repository are one, and a fork, which has another origin, is not. A folder with no origin (or one that is not an address)
 * is known by its git common directory alone, can match nothing else and can never be part of an organization.
 */
import type { McpRepoIdentity } from '../../../contract/index.ts';

const HOST = /^[a-z0-9][a-z0-9.-]*$/u;
const PATH = /^[a-z0-9._-]+(?:\/[a-z0-9._-]+)*$/u;

/** `[user@]host:path`, git's short form for ssh (no `://`, the colon before any slash). */
const SCP_LIKE = /^(?:[^@/:\s]+@)?([^/:\s@]+):(?!\/\/)(.+)$/u;

/** The address of a remote as `host/owner/name`, or `undefined` when it is a local path or not an address at all. */
export function normalizeOrigin(remote: string): string | undefined {
  const text = remote.trim();
  let host: string;
  let path: string;
  if (text.includes('://')) {
    let parsed: URL;
    try {
      parsed = new URL(text);
    } catch {
      return undefined;
    }
    host = parsed.hostname;
    path = parsed.pathname;
  } else {
    const scp = SCP_LIKE.exec(text);
    if (scp?.[1] === undefined || scp[2] === undefined) return undefined;
    host = scp[1];
    path = scp[2];
  }
  host = host.toLowerCase().replace(/^www\./u, '');
  path = path
    .toLowerCase()
    .replace(/\/+/gu, '/')
    .replace(/^\/|\/$/gu, '')
    .replace(/\.git$/u, '');
  return HOST.test(host) && PATH.test(path) ? `${host}/${path}` : undefined;
}

/** The GitHub owner (user or organization) an origin names; only `github.com/<owner>/<name>` has one. */
export function githubOwner(origin: string | undefined): string | undefined {
  const parts = origin?.split('/');
  return parts?.length === 3 && parts[0] === 'github.com' ? parts[1] : undefined;
}

/** What git said about a folder: its common directory, the real top of its work tree, the `origin` remote as written and the branch checked out (none: detached). */
export interface RepoFacts {
  readonly common: string;
  /** The realpath of the work tree's top, proved to be a listed worktree of `common`; absent for a folder git does not know. */
  readonly top?: string | undefined;
  readonly origin?: string | undefined;
  readonly branch?: string | undefined;
}

export function repoIdentity(facts: RepoFacts): McpRepoIdentity {
  const origin = facts.origin === undefined ? undefined : normalizeOrigin(facts.origin);
  return {
    key: origin ?? `local:${facts.common}`,
    common: facts.common,
    ...(facts.top === undefined ? {} : { top: facts.top }),
    ...(origin === undefined ? {} : { origin }),
    ...(facts.branch === undefined || facts.branch === '' ? {} : { branch: facts.branch }),
  };
}
