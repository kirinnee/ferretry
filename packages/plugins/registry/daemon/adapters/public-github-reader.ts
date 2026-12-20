/** One anonymous GitHub reader: the kernel owns checked DNS, sockets, redirect hosts and streaming limits. */
import type { PublicWebPort } from '@ferretry/kernel/contract';
import { GITHUB_HOSTS } from '../../contract/github.ts';
import type { GitHubReadPort } from '../lib/share/github.ts';
import { GitHubIntakeError } from '../lib/share/github-shapes.ts';

const CACHE_BYTES = 16 * 1024 * 1024;
const pinned = (url: URL): boolean =>
  url.hostname === 'api.github.com'
    ? /\/git\/trees\/[0-9a-f]{40}$/u.test(url.pathname)
    : /^\/[^/]+\/[^/]+\/[0-9a-f]{40}\//u.test(url.pathname);
const tail = (url: URL) => url.pathname.match(/\/[0-9a-f]{40}(?:\/.*)?$/u)?.[0];
function address(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new GitHubIntakeError(
      'github_address_refused',
      'Only public GitHub HTTPS addresses on port 443 can be read.',
    );
  }
  if (
    url.protocol !== 'https:' ||
    url.port !== '' ||
    url.username !== '' ||
    url.password !== '' ||
    url.hash !== '' ||
    !GITHUB_HOSTS.some(host => host === url.hostname)
  )
    throw new GitHubIntakeError(
      'github_address_refused',
      'Only public GitHub HTTPS addresses on port 443 can be read.',
    );
  return url;
}

export class PublicGitHubReader implements GitHubReadPort {
  readonly #cache = new Map<string, { readonly text: string; readonly size: number }>();
  constructor(
    private readonly web: PublicWebPort,
    private readonly now: () => number,
    private readonly cacheBytes = CACHE_BYTES,
  ) {}

  async text(input: string, maxBytes: number, deadline: number): Promise<string> {
    const url = address(input);
    const timeoutMs = Math.min(30_000, deadline - this.now());
    if (timeoutMs <= 0)
      throw new GitHubIntakeError('github_timeout', 'Stopped after 60 s; nothing was written. Try again.', 504);
    const cached = this.#cache.get(url.href);
    if (cached !== undefined) {
      if (cached.size > maxBytes)
        throw new GitHubIntakeError('github_download_limit', 'The download exceeds its size limit.');
      return cached.text;
    }
    try {
      const answer = await this.web.get(url.href, {
        maxBytes,
        maxHeaderBytes: 16_384,
        timeoutMs,
        allowedHosts: GITHUB_HOSTS,
        accept: url.hostname === 'api.github.com' ? 'application/vnd.github+json' : 'text/plain',
      });
      const final = address(answer.url);
      if (
        final.href !== url.href &&
        !(
          pinned(url) &&
          pinned(final) &&
          final.hostname === url.hostname &&
          tail(final) === tail(url) &&
          final.search === url.search
        )
      )
        throw new GitHubIntakeError(
          'github_redirect_refused',
          'GitHub redirected away from the pinned commit or file.',
        );
      if (this.now() >= deadline)
        throw new GitHubIntakeError('github_timeout', 'Stopped after 60 s; nothing was written. Try again.', 504);
      if (answer.status === 429 || (answer.status === 403 && answer.headers['x-ratelimit-remaining'] === '0')) {
        const reset = Number(answer.headers['x-ratelimit-reset']);
        const retryAt =
          Number.isSafeInteger(reset) && reset > 0 && reset <= 8_640_000_000_000
            ? new Date(reset * 1000).toISOString()
            : undefined;
        throw new GitHubIntakeError(
          'github_rate_limited',
          "GitHub's hourly limit is reached. Try again after the next hourly reset.",
          429,
          retryAt,
        );
      }
      if (answer.status !== 200 && answer.status !== 204)
        throw new GitHubIntakeError(
          answer.status === 404 ? 'github_not_found' : 'github_unavailable',
          'This public GitHub commit or file could not be read. Try again later.',
          answer.status === 404 ? 404 : 502,
        );
      const length = answer.headers['content-length'];
      if (
        answer.body.byteLength > maxBytes ||
        (length !== undefined && (!/^\d+$/u.test(length) || Number(length) > maxBytes))
      )
        throw new GitHubIntakeError('github_download_limit', 'The download exceeds its size limit.');
      let text: string;
      try {
        text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(answer.body);
      } catch {
        throw new GitHubIntakeError('github_text_invalid', 'This folder contains a file that is not UTF-8 text.');
      }
      const size = answer.body.byteLength;
      if (pinned(url) && size <= this.cacheBytes) {
        while (
          this.#cache.size >= 256 ||
          [...this.#cache.values()].reduce((total, entry) => total + entry.size, 0) + size > this.cacheBytes
        ) {
          const first = this.#cache.keys().next().value;
          if (first === undefined) break;
          this.#cache.delete(first);
        }
        this.#cache.set(url.href, { text, size });
      }
      return text;
    } catch (error) {
      if (error instanceof GitHubIntakeError) throw error;
      if (this.now() >= deadline)
        throw new GitHubIntakeError('github_timeout', 'Stopped after 60 s; nothing was written. Try again.', 504);
      throw new GitHubIntakeError('github_unavailable', 'GitHub could not be reached. Try again later.', 502);
    }
  }
}
