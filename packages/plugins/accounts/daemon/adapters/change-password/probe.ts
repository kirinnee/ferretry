import { isSiteHost, WELL_KNOWN_CHANGE } from '../../lib/change-password/plan.ts';

/**
 * THE SITE'S CHANGE PAGE, BY THE W3C WELL-KNOWN ADDRESS (https://w3c.github.io/webappsec-change-password-url/). A site "has" it only
 * when `/.well-known/change-password` ends in a page AND an address that must not exist answers 404 (otherwise every address
 * "exists" and the answer proves nothing). The daemon follows at most {@link MAX_HOPS} redirects, only on the same host and only over
 * https, sends no cookies and no credentials, and reads no body. Anything else is "not found": the recorded address is used next.
 */
const MAX_HOPS = 4;
const TIMEOUT_MS = 5_000;
const MISSING = '/.well-known/resource-that-should-not-exist-whose-status-code-should-not-be-200';

type Get = (
  url: string,
  init: { readonly redirect: 'manual'; readonly signal: AbortSignal },
) => Promise<Pick<Response, 'status' | 'headers'>>;

export function wellKnownProbe(get: Get = (url, init) => fetch(url, { ...init, method: 'GET', credentials: 'omit' })) {
  const status = async (url: string): Promise<{ readonly status: number; readonly url: string } | undefined> => {
    let at = url;
    for (let hop = 0; hop <= MAX_HOPS; hop += 1) {
      const answer = await get(at, { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (answer.status >= 300 && answer.status < 400) {
        const next = answer.headers.get('location');
        if (next === null) return undefined;
        let target: URL;
        try {
          target = new URL(next, at);
        } catch {
          return undefined;
        }
        if (target.protocol !== 'https:' || target.host !== new URL(url).host) return undefined;
        at = target.href;
        continue;
      }
      return { status: answer.status, url: at };
    }
    return undefined;
  };
  return async (host: string): Promise<string | undefined> => {
    const name = host.toLowerCase();
    if (!isSiteHost(name)) return undefined;
    const nothing = await status(`https://${name}${MISSING}`).catch(() => undefined);
    if (nothing?.status !== 404) return undefined;
    const found = await status(`https://${name}${WELL_KNOWN_CHANGE}`).catch(() => undefined);
    return found?.status === 200 ? found.url : undefined;
  };
}
