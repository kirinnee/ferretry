import type { FetchPort } from '@ferretry/kernel/contract';
import { readCappedText } from '@ferretry/std';
import {
  latestReleaseApiUrl,
  parseGitHubLatestRelease,
  parseGitHubNewestRelease,
  releasesApiUrl,
} from '../../contract/index.ts';
import type { LatestReleaseAnswer, LatestReleaseSource } from '../lib/ports.ts';

/** How long the latest-release question may take before the answer is "could not reach GitHub". */
const RELEASE_CHECK_TIMEOUT_MS = 10_000;

export type GitHubLatestReleaseOptions = {
  readonly timeoutMs?: number;
  /** Sent as `User-Agent`, which the GitHub API requires: `<daemon>/<version>`. */
  readonly userAgent: string;
} & (
  | { readonly channel?: 'stable' }
  /**
   * A test build (`5.0.0-rc.1`): reads the release list so it hears of the next pre-release, which GitHub's
   * `releases/latest` never names, and never of another major.
   */
  | { readonly channel: 'preview'; readonly current: string }
);

/**
 * ONE HTTP READ: what is the latest published release?
 *
 * A version compare only — nothing is downloaded here. `no-store` because a cached answer is an update nobody hears
 * about. It never throws and never retries: every failure is one plain sentence, and the domain keeps the last good
 * answer beside it.
 */
export class GitHubLatestRelease implements LatestReleaseSource {
  private readonly timeoutMs: number;

  constructor(
    private readonly network: FetchPort,
    private readonly options: GitHubLatestReleaseOptions,
  ) {
    this.timeoutMs = options.timeoutMs ?? RELEASE_CHECK_TIMEOUT_MS;
  }

  async latest(): Promise<LatestReleaseAnswer> {
    const preview = this.options.channel === 'preview' ? this.options.current : undefined;
    const cap = preview === undefined ? MAX_ANSWER_BYTES : MAX_LIST_BYTES;
    let response: Response;
    try {
      response = await this.network.request(preview === undefined ? latestReleaseApiUrl() : releasesApiUrl(), {
        cache: 'no-store',
        headers: { accept: 'application/vnd.github+json', 'user-agent': this.options.userAgent },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      return { kind: 'failed', reason: 'could not reach GitHub' };
    }
    if (!response.ok) return { kind: 'failed', reason: `GitHub answered ${String(response.status)}` };
    const declared = Number(response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > cap) {
      await response.body?.cancel().catch(() => undefined);
      return { kind: 'failed', reason: 'GitHub answer too large' };
    }
    let body: string | undefined;
    try {
      body = await readCappedText(response, cap);
    } catch {
      return { kind: 'failed', reason: 'could not read the GitHub answer' };
    }
    if (body === undefined) return { kind: 'failed', reason: 'GitHub answer too large' };
    const json = parseJson(body);
    const release = preview === undefined ? parseGitHubLatestRelease(json) : parseGitHubNewestRelease(json, preview);
    return release === undefined
      ? { kind: 'failed', reason: 'GitHub did not name a published release' }
      : { kind: 'ok', release };
  }
}

/** The release answer is a few hundred bytes; anything past this is refused unread-to-the-end. */
const MAX_ANSWER_BYTES = 64 * 1024;

/** Ten releases with their asset lists: a few tens of KiB each at most. */
const MAX_LIST_BYTES = 1024 * 1024;

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
