/** Fixed GitHub hosts, anonymous GETs only. Public arbitrary-host intake uses a separate, DNS-pinned kernel port. */
import type { Clock, FetchPort } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import type { GitHubReadPort } from '../lib/share/github.ts';
import { GitHubIntakeError } from '../lib/share/github-shapes.ts';

import { GITHUB_HOSTS } from '../../contract/github.ts';
const CACHE_BYTES = 16 * 1024 * 1024;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const pinned = (url: URL) =>
  url.hostname === 'api.github.com'
    ? /\/git\/trees\/[0-9a-f]{40}$/u.test(url.pathname)
    : /^\/[^/]+\/[^/]+\/[0-9a-f]{40}\//u.test(url.pathname);
function address(value: string): URL {
  const url = new URL(value);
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
export class HttpGitHubReader implements GitHubReadPort {
  readonly #cache = new Map<string, { readonly text: string; readonly size: number }>();
  constructor(
    private readonly fetcher: FetchPort,
    private readonly clock: Clock,
    private readonly cacheBytes = CACHE_BYTES,
  ) {}

  async text(input: string, maxBytes: number, deadline: number): Promise<string> {
    let url = address(input);
    if (this.clock.nowMs() >= deadline)
      throw new GitHubIntakeError('github_timeout', 'Stopped after 60 s; nothing was written. Try again.', 504);
    const cached = this.#cache.get(url.href);
    if (cached !== undefined) {
      if (cached.size > maxBytes)
        throw new GitHubIntakeError('github_download_limit', 'The download exceeds its size limit.');
      return cached.text;
    }
    const controller = new AbortController();
    let rejectTimeout: (error: Error) => void = () => undefined;
    const timeout = new Promise<never>((_, reject) => {
      rejectTimeout = reject;
    });
    const cancel = this.clock.after(milliseconds(Math.max(0, deadline - this.clock.nowMs())), () => {
      controller.abort();
      rejectTimeout(
        new GitHubIntakeError('github_timeout', 'Stopped after 60 s; nothing was written. Try again.', 504),
      );
    });
    const work = async () => {
      for (let redirects = 0; ; redirects += 1) {
        const response = await this.fetcher.request(url, {
          method: 'GET',
          redirect: 'manual',
          credentials: 'omit',
          headers: { Accept: url.hostname === 'api.github.com' ? 'application/vnd.github+json' : 'text/plain' },
          signal: controller.signal,
        });
        if (REDIRECTS.has(response.status)) {
          await response.body?.cancel();
          const location = response.headers.get('location');
          if (redirects >= 3 || location === null)
            throw new GitHubIntakeError(
              'github_redirect_refused',
              'GitHub redirected too many times or omitted its destination.',
            );
          const next = address(new URL(location, url).href);
          const original = address(input);
          if (
            pinned(original) &&
            (next.hostname !== original.hostname ||
              next.pathname.match(/\/[0-9a-f]{40}(?:\/.*)?$/u)?.[0] !==
                original.pathname.match(/\/[0-9a-f]{40}(?:\/.*)?$/u)?.[0])
          )
            throw new GitHubIntakeError(
              'github_redirect_refused',
              'GitHub redirected away from the pinned commit or file.',
            );
          url = next;
          continue;
        }
        if (!response.ok) {
          await response.body?.cancel();
          const remaining = response.headers.get('x-ratelimit-remaining');
          if (response.status === 429 || (response.status === 403 && remaining === '0')) {
            const reset = Number(response.headers.get('x-ratelimit-reset'));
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
          throw new GitHubIntakeError(
            response.status === 404 ? 'github_not_found' : 'github_unavailable',
            'This public GitHub commit or file could not be read. Try again later.',
            response.status === 404 ? 404 : 502,
          );
        }
        const length = response.headers.get('content-length');
        if (length !== null && (!/^\d+$/u.test(length) || Number(length) > maxBytes)) {
          await response.body?.cancel();
          throw new GitHubIntakeError('github_download_limit', 'The download exceeds its size limit.');
        }
        const reader = response.body?.getReader();
        if (reader === undefined) return '';
        const abortRead = () => {
          void reader.cancel().catch(() => undefined);
        };
        controller.signal.addEventListener('abort', abortRead, { once: true });
        if (controller.signal.aborted) abortRead();
        const chunks: Uint8Array[] = [];
        let size = 0;
        try {
          for (;;) {
            const part = await reader.read();
            if (part.done) break;
            size += part.value.byteLength;
            if (size > maxBytes)
              throw new GitHubIntakeError('github_download_limit', 'The download exceeds its size limit.');
            chunks.push(part.value);
          }
        } finally {
          controller.signal.removeEventListener('abort', abortRead);
          await reader.cancel();
          reader.releaseLock();
        }
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.length;
        }
        let text: string;
        try {
          text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
        } catch {
          throw new GitHubIntakeError('github_text_invalid', 'This folder contains a file that is not UTF-8 text.');
        }
        // Cache only immutable commit reads. Resolution reads always go upstream, including an update.
        if (pinned(address(input)) && size <= this.cacheBytes && !controller.signal.aborted) {
          while (
            this.#cache.size >= 256 ||
            [...this.#cache.values()].reduce((sum, entry) => sum + entry.size, 0) + size > this.cacheBytes
          ) {
            const oldest = this.#cache.keys().next().value;
            if (oldest === undefined) break;
            this.#cache.delete(oldest);
          }
          this.#cache.set(input, { text, size });
        }
        return text;
      }
    };
    try {
      return await Promise.race([work(), timeout]);
    } catch (error) {
      if (error instanceof GitHubIntakeError) throw error;
      throw new GitHubIntakeError('github_unavailable', 'GitHub could not be reached. Try again later.', 502);
    } finally {
      cancel();
      controller.abort();
    }
  }
}
