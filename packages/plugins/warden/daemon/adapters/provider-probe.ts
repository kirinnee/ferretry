import type { Clock, FetchPort } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import { PROBE_TIMEOUT_MS } from '../lib/outage.ts';

/** The error codes of a request that never reached the host: name, route, refusal or reset. Anything else is not "offline". */
const CONNECTION_FAILURES: ReadonlySet<string> = new Set([
  'ConnectionRefused',
  'ConnectionClosed',
  'FailedToOpenSocket',
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
]);

/**
 * One connectivity probe: a plain HEAD to a provider's own API host, nothing sent about the user (no body, no credential).
 * ANY HTTP answer, a 401 or a 404 included, is online. A failure at the connection (name, route, reset) or no answer in
 * five seconds is `false`. Any OTHER failure (the manifest allowlist refusing the host, a bug) throws: it proves nothing about
 * the internet, so the caller reads it as unclear, never as an outage.
 */
export class ProviderProbe {
  constructor(
    private readonly fetch: FetchPort,
    private readonly clock: Pick<Clock, 'after'>,
    private readonly timeoutMs: number = PROBE_TIMEOUT_MS,
  ) {}

  async reaches(host: string): Promise<boolean> {
    const aborter = new AbortController();
    const cancel = this.clock.after(milliseconds(this.timeoutMs), () => aborter.abort());
    try {
      const response = await this.fetch.request(`https://${host}/`, {
        method: 'HEAD',
        cache: 'no-store',
        redirect: 'manual',
        signal: aborter.signal,
      });
      await response.body?.cancel().catch(() => undefined);
      return true;
    } catch (error) {
      if (aborter.signal.aborted) return false;
      const code = (error as { code?: unknown } | null)?.code;
      if (typeof code === 'string' && CONNECTION_FAILURES.has(code)) return false;
      throw error;
    } finally {
      cancel();
    }
  }
}
