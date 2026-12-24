import { readCappedText } from '@ferretry/std';
import {
  compareVersions,
  isPrereleaseVersion,
  latestReleaseApiUrl,
  parseGitHubLatestRelease,
  parseGitHubNewestRelease,
  parseGitHubStableReleases,
  parseGitHubNewestTag,
  releasesApiUrl,
  releaseTagsApiUrl,
  type LatestRelease,
} from '@ferretry/plugin-updates/contract';
import type { ILatestReleasePort, LatestReleaseAnswer } from '../../lib/update/ports.ts';

/** The narrow slice of `fetch` a release read needs, injected so no suite dials out. */
export type ReleaseFetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface GitHubLatestReleaseOptions {
  readonly fetcher?: ReleaseFetch;
  readonly timeoutMs?: number;
}

const RELEASE_TIMEOUT_MS = 15_000;

/** The answer cap, the daemon's too: 20 releases with their asset lists are about 420 KB. */
const MAX_ANSWER_BYTES = 1024 * 1024;

/**
 * The latest published release, asked of the GitHub releases API — the release GoReleaser publishes —
 * and the newest tag, asked of the tags API.
 *
 * It never throws: every failure is one `failed` sentence, because `fy daemon update` reports it and
 * stops, and `--check` prints it beside what it does know.
 */
export class GitHubLatestRelease implements ILatestReleasePort {
  private readonly fetcher: ReleaseFetch;
  private readonly timeoutMs: number;

  constructor(
    private readonly product: string,
    options: GitHubLatestReleaseOptions = {},
  ) {
    // Wrapped rather than stored bare, so the builtin is never invoked with this object as receiver.
    this.fetcher = options.fetcher ?? ((input, init) => fetch(input, init));
    this.timeoutMs = options.timeoutMs ?? RELEASE_TIMEOUT_MS;
  }

  async latest(current?: string): Promise<LatestReleaseAnswer> {
    // With no running version there is no major to follow: GitHub's own "latest" answers.
    const body = await this.#read(current === undefined ? latestReleaseApiUrl() : releasesApiUrl());
    if ('failed' in body) return { kind: 'failed', reason: body.failed };
    const release =
      current === undefined
        ? parseGitHubLatestRelease(body.json)
        : isPrereleaseVersion(current)
          ? parseGitHubNewestRelease(body.json, current)
          : stableTarget(body.json, current);
    if (release === undefined) {
      // The list was read and holds none of this major: not "up to date", and not unknown by accident.
      const published =
        current !== undefined &&
        !isPrereleaseVersion(current) &&
        parseGitHubStableReleases(body.json, current).published;
      return {
        kind: 'failed',
        reason: published
          ? `GitHub's 20 newest releases hold none of version ${current.split('.')[0] ?? current}`
          : 'GitHub named no published release',
      };
    }
    return { kind: 'found', release };
  }

  async newestTag(): Promise<LatestReleaseAnswer> {
    const body = await this.#read(releaseTagsApiUrl());
    if ('failed' in body) return { kind: 'failed', reason: body.failed };
    const release = parseGitHubNewestTag(body.json);
    if (release === undefined) return { kind: 'failed', reason: 'GitHub named no release tag' };
    return { kind: 'found', release };
  }

  async #read(url: string): Promise<{ readonly json: unknown } | { readonly failed: string }> {
    let response: Response;
    try {
      response = await this.fetcher(url, {
        headers: { accept: 'application/vnd.github+json', 'user-agent': this.product },
        cache: 'no-store',
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      return { failed: 'could not reach GitHub' };
    }
    if (!response.ok) return { failed: `GitHub answered ${String(response.status)}` };
    // The same size cap as the daemon's read: a list of 20 releases is about 420 KB.
    const declared = Number(response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > MAX_ANSWER_BYTES) {
      await response.body?.cancel().catch(() => undefined);
      return { failed: 'GitHub answer too large' };
    }
    let text: string | undefined;
    try {
      text = await readCappedText(response, MAX_ANSWER_BYTES);
    } catch {
      return { failed: 'could not read the GitHub answer' };
    }
    if (text === undefined) return { failed: 'GitHub answer too large' };
    try {
      return { json: JSON.parse(text) as unknown };
    } catch {
      return { failed: 'GitHub answered something that is not JSON' };
    }
  }
}

/**
 * What a stable build is told: the newest stable release of its own major while that is newer than it, otherwise
 * the newest stable release of a later major (which the updater tells of and refuses without `--major`).
 * While a 5.x is held `releases/latest` names 4.x, so the list is read once and gives both.
 */
function stableTarget(json: unknown, current: string): LatestRelease | undefined {
  const { own, newerMajor } = parseGitHubStableReleases(json, current);
  if (own !== undefined && compareVersions(own.version, current) === 1) return own;
  return newerMajor ?? own;
}
