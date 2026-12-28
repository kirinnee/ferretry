import type { Clock, FetchPort } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import { PROBE_TIMEOUT_MS, type Reach } from '../lib/outage.ts';

/** The error codes of a request that never reached the host: it was refused, or its name or route does not exist. Anything else proves nothing. */
const CONNECTION_FAILURES: ReadonlySet<string> = new Set([
  'ConnectionRefused',
  'FailedToOpenSocket',
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
]);

/**
 * One connectivity probe: a plain HEAD to a provider's own API host, nothing sent about the user (no body, no credential,
 * redirects not followed). ANY HTTP answer, a 401 or a 404 included, is `answered`. A refusal at the connection or a
 * name that does not resolve is `failed`. No answer in five seconds is `silent`: alone it proves nothing (a slow provider),
 * but every host silent twice in a row is a network that swallows packets (`Connectivity`). An abort from the caller, a
 * reset, the manifest allowlist refusing the host or any other error is `unclear`.
 */
export class ProviderProbe {
  constructor(
    private readonly fetch: FetchPort,
    private readonly clock: Pick<Clock, 'after'>,
    private readonly timeoutMs: number = PROBE_TIMEOUT_MS,
  ) {}

  async reaches(host: string, outer?: AbortSignal): Promise<Reach> {
    const aborter = new AbortController();
    const stop = (): void => aborter.abort();
    outer?.addEventListener('abort', stop, { once: true });
    if (outer?.aborted === true) stop();
    let timedOut = false;
    const cancel = this.clock.after(milliseconds(this.timeoutMs), () => {
      timedOut = outer?.aborted !== true;
      stop();
    });
    try {
      const response = await this.fetch.request(`https://${host}/`, {
        method: 'HEAD',
        cache: 'no-store',
        redirect: 'manual',
        signal: aborter.signal,
      });
      await response.body?.cancel().catch(() => undefined);
      return 'answered';
    } catch (error) {
      if (aborter.signal.aborted) return timedOut ? 'silent' : 'unclear';
      const code = (error as { code?: unknown } | null)?.code;
      return typeof code === 'string' && CONNECTION_FAILURES.has(code) ? 'failed' : 'unclear';
    } finally {
      cancel();
      outer?.removeEventListener('abort', stop);
    }
  }
}
