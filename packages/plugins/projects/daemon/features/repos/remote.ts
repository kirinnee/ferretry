import type { GitProvider } from '../../../contract/index.ts';
import type { HostOf } from './ssh-alias.ts';

/**
 * Which host and `owner/name` a git remote URL names, in every spelling git accepts: `https://host/o/r(.git)`,
 * `ssh://git@host/o/r(.git)` and `git@host:o/r(.git)`.
 *
 * COPIED from Board's `daemon/lib/github/remote.ts` `parseGitRemote` (r9 B5 decision): Board's contract does not export
 * it, and a plugin may not import another plugin's daemon code. It reads the host as written; an SSH alias is resolved
 * by `describeRemoteVia` below. Keep the two patterns in step.
 */
interface GitRemote {
  readonly host: string;
  readonly repo: string;
  /** Reached over SSH (`ssh://` or `git@host:o/r`), so its host may be an alias in the ssh config, not a real host. */
  readonly ssh: boolean;
}

const PATH = String.raw`([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?`;
const HTTPS = new RegExp(String.raw`^https:\/\/(?:[^@/]+@)?([A-Za-z0-9.-]+)(?::\d+)?\/${PATH}$`, 'u');
const SSH_URL = new RegExp(String.raw`^ssh:\/\/(?:[^@/]+@)?([A-Za-z0-9][A-Za-z0-9._-]*)(?::\d+)?\/${PATH}$`, 'u');
const SCP = new RegExp(String.raw`^(?:[^@/:]+@)?([A-Za-z0-9][A-Za-z0-9._-]*):(?!\/)${PATH}$`, 'u');

export const parseGitRemote = (url: string): GitRemote | null => {
  const trimmed = url.trim();
  for (const [pattern, ssh] of [
    [HTTPS, false],
    [SSH_URL, true],
    [SCP, true],
  ] as const) {
    const match = pattern.exec(trimmed);
    if (match?.[1] !== undefined && match[2] !== undefined && match[3] !== undefined)
      return { host: match[1].toLowerCase(), ssh, repo: `${match[2]}/${match[3]}` };
  }
  return null;
};

const SSH_PORT = /^ssh:\/\/(?:[^@/]+@)?[^:/@]+:(\d+)\//u;

/**
 * The SSH nickname of a remote exactly as it is written (its spelling, and the port the URL names), not as the scan
 * reads it. A git rewrite (`insteadOf`) matches the text of the URL, letter case and port included, so the rewrite
 * for `GitHub-Work:o/r` and `ssh://github-work:22/o/r` has to be built from what was written.
 */
const spellingOf = (url: string): { name: string; port?: number } | undefined => {
  const trimmed = url.trim();
  const written = SSH_URL.exec(trimmed)?.[1] ?? SCP.exec(trimmed)?.[1];
  if (written === undefined) return undefined;
  const port = Number(SSH_PORT.exec(trimmed)?.[1]);
  return { name: written, ...(Number.isInteger(port) && port > 0 && port <= 65_535 ? { port } : {}) };
};

const GITHUB_HOSTS: ReadonlySet<string> = new Set(['github.com', 'ssh.github.com']);

/**
 * What a project shows of a remote: `https://<host>/<owner>/<name>` and the provider. The text as written is NEVER
 * kept: an `https://user:token@host/...` remote carries a credential, and this record is listed to every caller.
 */
export const describeRemote = (
  url: string,
  resolvedHost?: string,
): { remote: string; provider?: GitProvider } | undefined => {
  const parsed = parseGitRemote(url);
  if (parsed === null) return undefined;
  const github = GITHUB_HOSTS.has(resolvedHost ?? parsed.host);
  const host = github ? 'github.com' : parsed.host;
  return { remote: `https://${host}/${parsed.repo}`, ...(github ? { provider: 'github' as const } : {}) };
};

/**
 * {@link describeRemote} for a remote whose SSH host may be a nickname (`github-atomi:Org/repo.git`): when the host as
 * written is not GitHub's, `hostOf` says where the alias really goes, and a GitHub answer reads as GitHub. A host that
 * cannot be told (or is another host) stays as written.
 */
export const describeRemoteVia = async (
  url: string,
  hostOf: HostOf,
): Promise<{ remote: string; provider?: GitProvider; via?: string; viaPort?: number } | undefined> => {
  const parsed = parseGitRemote(url);
  if (parsed === null) return undefined;
  if (!parsed.ssh || GITHUB_HOSTS.has(parsed.host)) return describeRemote(url);
  const resolved = await hostOf(parsed.host);
  const github = resolved !== null && GITHUB_HOSTS.has(resolved);
  const described = describeRemote(url, github ? resolved : undefined);
  // The nickname itself is a public name (a host in the ssh config, never a credential): kept so a wizard can ask
  // "who does this nickname sign in as?" (B5-19 S9).
  if (described === undefined) return undefined;
  if (!github) return described;
  const written = spellingOf(url);
  return {
    ...described,
    via: written?.name ?? parsed.host,
    ...(written?.port === undefined ? {} : { viaPort: written.port }),
  };
};

/**
 * The URL of `origin` (else the first remote) in the text of a `.git/config`. A line-by-line read, not a git config
 * parser: only `[remote "<name>"]` sections and their `url =` lines matter.
 */
export function remoteUrlOfConfig(text: string): string | undefined {
  const found: { name: string; url: string }[] = [];
  let section: string | undefined;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#') || line.startsWith(';')) continue;
    const header = /^\[\s*([A-Za-z0-9.-]+)(?:\s+"((?:[^"\\]|\\.)*)")?\s*\]$/u.exec(line);
    if (header !== null) {
      section = header[1]?.toLowerCase() === 'remote' ? (header[2] ?? '') : undefined;
      continue;
    }
    const value = /^url\s*=\s*(.+)$/iu.exec(line);
    if (section !== undefined && value?.[1] !== undefined)
      found.push({ name: section, url: value[1].trim().replace(/^"(.*)"$/u, '$1') });
  }
  return (found.find(entry => entry.name === 'origin') ?? found[0])?.url;
}
