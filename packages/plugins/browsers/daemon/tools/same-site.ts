import { sameSite as sameHostSite } from '../challenges/recognise.ts';

/**
 * THE SAME SITE, as one pure function (a sign-in's landing, docs/input-requests.md "A sign-in is one request", fact 4): a sign-in
 * that began at `login.example.com` may land on `app.example.com` and still be the owner's site. Never a guess about who owns a name:
 * the one list of public endings the repo already uses (`getDomain` with private domains, in `recognise.ts`) decides what a
 * registrable name is, so `co.uk` takes three parts and `a.pages.dev` and `b.pages.dev` are two sites.
 *
 * - `https` only, and `http` only on this very machine.
 * - A numeric address, `localhost` or a name without a dot is only ever the very same address (same origin).
 * - Ports are part of the site: another port is another site.
 */

const LOCAL_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Whether two web origins are the same site by the rules above. Anything that is not an exact web origin is never the same. */
export function sameSite(a: string, b: string): boolean {
  let x: URL;
  let y: URL;
  try {
    x = new URL(a);
    y = new URL(b);
  } catch {
    return false;
  }
  for (const url of [x, y]) {
    const local = LOCAL_HOSTS.has(url.hostname);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return false;
  }
  if (x.origin === y.origin) return true;
  if (x.protocol !== y.protocol || x.port !== y.port) return false;
  return sameHostSite(x.hostname.toLowerCase(), y.hostname.toLowerCase());
}
