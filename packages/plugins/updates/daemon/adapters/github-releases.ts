import type { FetchPort } from '@ferretry/kernel/contract';
import { latestReleaseApiUrl, parseGitHubLatestRelease } from '../../contract/index.ts';
import type { LatestReleaseAnswer, LatestReleaseSource } from '../lib/ports.ts';

/** How long the latest-release question may take before the answer is "could not reach GitHub". */
const RELEASE_CHECK_TIMEOUT_MS = 10_000;

export interface GitHubLatestReleaseOptions {
  readonly timeoutMs?: number;
  /** Sent as `User-Agent`, which the GitHub API requires: `<daemon>/<version>`. */
  readonly userAgent: string;
}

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
    let response: Response;
    try {
      response = await this.network.request(latestReleaseApiUrl(), {
        cache: 'no-store',
        headers: { accept: 'application/vnd.github+json', 'user-agent': this.options.userAgent },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      return { kind: 'failed', reason: 'could not reach GitHub' };
    }
    if (!response.ok) return { kind: 'failed', reason: `GitHub answered ${String(response.status)}` };
    const declared = Number(response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > MAX_ANSWER_BYTES) {
      await response.body?.cancel().catch(() => undefined);
      return { kind: 'failed', reason: 'GitHub answer too large' };
    }
    let body: string | undefined;
    try {
      body = await readCappedText(response, MAX_ANSWER_BYTES);
    } catch {
      return { kind: 'failed', reason: 'could not read the GitHub answer' };
    }
    if (body === undefined) return { kind: 'failed', reason: 'GitHub answer too large' };
    const release = parseGitHubLatestRelease(parseJson(body));
    return release === undefined
      ? { kind: 'failed', reason: 'GitHub did not name a published release' }
      : { kind: 'ok', release };
  }
}

/** The release answer is a few hundred bytes; anything past this is refused unread-to-the-end. */
const MAX_ANSWER_BYTES = 64 * 1024;

/** Reads the body as text up to `limit` bytes; `undefined` when it is larger (the rest is cancelled). */
async function readCappedText(response: Response, limit: number): Promise<string | undefined> {
  if (response.body === null) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    total += part.value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => undefined);
      return undefined;
    }
    chunks.push(part.value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
