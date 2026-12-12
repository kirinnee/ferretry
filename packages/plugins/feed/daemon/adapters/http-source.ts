import type { FetchPort } from '@ferretry/kernel/contract';
import { readCappedText } from '@ferretry/std';
import { FEED_FILE, FEED_MAX_BYTES } from '../../contract/index.ts';
import type { FeedBody, FeedSource } from '../lib/ports.ts';

/** How long one read of the origin may take before it is given up as unreachable. */
const READ_TIMEOUT_MS = 30_000;

/** The feed's origin over the kernel's fetch port, which allows only the host the manifest declared. */
export class HttpFeedSource implements FeedSource {
  constructor(
    private readonly fetch: FetchPort,
    private readonly origin: string,
  ) {}

  async read(signal: AbortSignal): Promise<FeedBody> {
    try {
      const url = new URL(FEED_FILE, `${this.origin.replace(/\/+$/u, '')}/`);
      const response = await this.fetch.request(url, {
        headers: { accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(READ_TIMEOUT_MS)]),
      });
      if (response.status !== 200) return { kind: 'failed', reason: `the origin answered ${String(response.status)}` };
      const declared = Number(response.headers.get('content-length') ?? 0);
      if (declared > FEED_MAX_BYTES) {
        await response.body?.cancel().catch(() => undefined);
        return { kind: 'failed', reason: 'the feed is larger than a feed may be' };
      }
      // Streamed with a cap, so a body with no length (or a false one) is never held past it.
      const text = await readCappedText(response, FEED_MAX_BYTES);
      if (text === undefined) return { kind: 'failed', reason: 'the feed is larger than a feed may be' };
      return { kind: 'ok', text };
    } catch (error) {
      return { kind: 'failed', reason: error instanceof Error ? error.message.slice(0, 120) : 'no answer' };
    }
  }
}
