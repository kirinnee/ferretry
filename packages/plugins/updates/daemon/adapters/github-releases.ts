import type { FetchPort } from '@ferretry/kernel/contract';
import { readCappedText } from '@ferretry/std';
import { parseGitHubNewestRelease, parseGitHubStableReleases, releasesApiUrl } from '../../contract/index.ts';
import type { LatestReleaseAnswer, LatestReleaseSource } from '../lib/ports.ts';

/** How long the latest-release question may take before the answer is "could not reach GitHub". */
const RELEASE_CHECK_TIMEOUT_MS = 10_000;

export interface GitHubLatestReleaseOptions {
  readonly timeoutMs?: number;
  /** Sent as `User-Agent`, which the GitHub API requires: `<daemon>/<version>`. */
  readonly userAgent: string;
  /** The running version: both channels read the release list and stay inside this major. */
  readonly current: string;
  /**
   * `stable` (the default): the newest STABLE release of the running major. While a 5.x is held GitHub's
   * `releases/latest` stays on 4.x, so asking it would say "up to date" for ever.
   * `preview` (a test build, `5.0.0-rc.1`): the newest release of this major, pre-releases included.
   */
  readonly channel?: 'stable' | 'preview';
}

/**
 * ONE HTTP READ: what is the newest published release of this major?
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
    const { current } = this.options;
    const preview = this.options.channel === 'preview';
    let response: Response;
    try {
      response = await this.network.request(releasesApiUrl(), {
        cache: 'no-store',
        headers: { accept: 'application/vnd.github+json', 'user-agent': this.options.userAgent },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      return { kind: 'failed', reason: 'could not reach GitHub' };
    }
    if (!response.ok) return { kind: 'failed', reason: `GitHub answered ${String(response.status)}` };
    const declared = Number(response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > MAX_LIST_BYTES) {
      await response.body?.cancel().catch(() => undefined);
      return { kind: 'failed', reason: 'GitHub answer too large' };
    }
    let body: string | undefined;
    try {
      body = await readCappedText(response, MAX_LIST_BYTES);
    } catch {
      return { kind: 'failed', reason: 'could not read the GitHub answer' };
    }
    if (body === undefined) return { kind: 'failed', reason: 'GitHub answer too large' };
    const json = parseJson(body);
    if (preview) {
      const newest = parseGitHubNewestRelease(json, current);
      return newest === undefined
        ? { kind: 'failed', reason: 'GitHub did not name a published release' }
        : { kind: 'ok', release: newest };
    }
    const { own, published } = parseGitHubStableReleases(json, current);
    if (own !== undefined) return { kind: 'ok', release: own };
    // The list was read and holds none of this major: not "up to date", and not unknown by accident. A failed check
    // keeps the check time and the last good answer, which a new answer kind would lose.
    return {
      kind: 'failed',
      reason: published
        ? `GitHub's 20 newest releases hold none of version ${current.split('.')[0] ?? current}`
        : 'GitHub did not name a published release',
    };
  }
}

/** Twenty releases with their asset lists: measured about 17 KB each, so about 420 KB; anything past 1 MiB is refused. */
const MAX_LIST_BYTES = 1024 * 1024;

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
