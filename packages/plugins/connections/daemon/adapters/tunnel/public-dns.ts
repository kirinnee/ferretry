/**
 * DOES A TUNNEL'S NAME EXIST IN PUBLIC DNS YET?
 *
 * `cloudflared` registers at the edge a few seconds BEFORE the hostname the service created is visible to resolvers
 * (measured on a real tunnel: registered at 3.8 s, a public resolver still said "no such name" at 5.5 s and knew it at 7.5 s;
 * another until 11 to 13 s). A computer that asks in that gap may keep the "no" for as long as the zone's negative TTL says
 * (1800 s there), so a tunnel announced as started the moment it registered looks dead to a device that tried at once.
 * One DNS-over-HTTPS read, through the same injected fetch as the other hosted reads; it never throws and never retries.
 */
import type { TunnelServiceFetch } from './hosted-tunnel-service.ts';

/** The public resolver asked, and how long one read may take. */
const DOH = 'https://cloudflare-dns.com/dns-query';
const READ_TIMEOUT_MS = 3_000;

/** DNS's own answer code for "no error". */
const NO_ERROR = 0;

export class PublicDnsCheck {
  constructor(private readonly fetcher: TunnelServiceFetch) {}

  /** Whether `host` has an address record now. A read that fails answers `false`: the caller decides how long to wait. */
  async resolves(host: string): Promise<boolean> {
    try {
      const response = await this.fetcher(`${DOH}?name=${encodeURIComponent(host)}&type=A`, {
        headers: { accept: 'application/dns-json' },
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(READ_TIMEOUT_MS),
      });
      if (!response.ok) return false;
      const answer = (await response.json()) as { readonly Status?: unknown; readonly Answer?: unknown };
      return answer.Status === NO_ERROR && Array.isArray(answer.Answer) && answer.Answer.length > 0;
    } catch {
      return false;
    }
  }
}
