import type { BrowserPasswordLimits } from '@ferretry/plugin-browsers/contract';
import { placeHosts, type SignInSummary } from '../../../contract/routes/index.ts';
import type { GenerateRequest } from '../generator.ts';

/**
 * THE PURE RULES OF A PASSWORD CHANGE (W4-1b): which site, which page, what the site's own box allows. No store, no clock, no
 * browser and no value: the service in `service.ts` calls these and holds the ports.
 */

/** The W3C well-known address a site publishes for "where to change a password". */
export const WELL_KNOWN_CHANGE = '/.well-known/change-password';

/** A site host the daemon may fetch and the machine may open: a dotted name, never an address or a local name. */
export const isSiteHost = (host: string): boolean =>
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/u.test(host) &&
  !/^\d+(?:\.\d+)*$/u.test(host);

/**
 * The one site a change is for. An account that signs in at one site is that site; one that signs in at several needs the host
 * named (`wanted`), and only one of ITS OWN hosts is accepted. Terminal sign-ins are not sites.
 */
export function hostOf(
  signIns: readonly Pick<SignInSummary, 'place' | 'method'>[],
  wanted?: string,
): { readonly ok: true; readonly host: string } | { readonly ok: false; readonly why: string } {
  const hosts = [
    ...new Set(
      signIns
        .filter(signIn => signIn.place.kind === 'site' && signIn.method.kind === 'password')
        .flatMap(signIn => placeHosts(signIn.place))
        .filter(isSiteHost),
    ),
  ];
  if (hosts.length === 0)
    return { ok: false, why: 'The account has no password sign-in on a website, so there is no site to change it on.' };
  if (wanted !== undefined) {
    const host = wanted.toLowerCase();
    return hosts.includes(host)
      ? { ok: true, host }
      : { ok: false, why: `${host} is not one of this account's sites (${hosts.join(', ')}).` };
  }
  const [only] = hosts;
  return hosts.length === 1 && only !== undefined
    ? { ok: true, host: only }
    : { ok: false, why: `The account signs in at several sites (${hosts.join(', ')}); name the one to change.` };
}

/** An https address on exactly `host`, as a browser writes it, or nothing: the only kind of page the machine opens. */
export function boundTo(url: string | undefined, host: string): string | undefined {
  if (url === undefined) return undefined;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.host === host.toLowerCase() && !parsed.username && !parsed.password
      ? parsed.href
      : undefined;
  } catch {
    return undefined;
  }
}

export interface Located {
  /** The site's `/.well-known/change-password`: a browser follows it to the real page, and the machine reads that page. */
  readonly url: string;
  /** The address the owner recorded, tried only when the first shows no change form. */
  readonly fallback?: string;
}

/**
 * Where the change page is: the site's `/.well-known/change-password` first (the machine's own window follows it, so the daemon fetches
 * no site itself), then the address the owner recorded for the account when that page is no change form. Each must be an https page of
 * THIS host. There is no third choice: a site with neither is stopped with the sentence below, and the owner records the page.
 */
export function locate(host: string, recorded: string | undefined): Located {
  const own = boundTo(recorded, host);
  return { url: `https://${host}${WELL_KNOWN_CHANGE}`, ...(own === undefined ? {} : { fallback: own }) };
}

/** What a stop at the well-known page says when the owner recorded no other page. */
export const noPageWords = (host: string): string =>
  `${host} publishes no ${WELL_KNOWN_CHANGE} the machine can read as a change form, and no change page is recorded for this account. Nothing was typed. The owner can record it with fy account password change-url.`;

/**
 * What the site's own box allows, as the generator's request. `undefined`: the rules could not be read whole, so nothing may be made
 * (never a fall back to defaults). Classes the page permits become an `allowed:` list, a minimum becomes `minlength`.
 */
export function requestOf(limits: BrowserPasswordLimits | undefined): GenerateRequest | undefined {
  if (limits?.unreadable === true) return undefined;
  const rules = [
    limits?.minLength === undefined ? '' : `minlength: ${String(limits.minLength)}`,
    limits?.classes === undefined || limits.classes.length === 0 ? '' : `allowed: ${limits.classes.join(', ')}`,
  ].filter(part => part !== '');
  return {
    style: 'random',
    ...(limits?.maxLength === undefined ? {} : { maxlength: limits.maxLength }),
    ...(rules.length === 0 ? {} : { rules: rules.join('; ') }),
  };
}

/** The sentence a stop tells, fixed: it names what was kept, so nobody has to guess what state the account is in. */
export function stoppedWords(why: string, ctx: { readonly pending: boolean; readonly typed: boolean }): string {
  const kept = ctx.pending
    ? ctx.typed
      ? ' The site may already hold the new password: check the site. The old password is still the current one here, and the new one is kept as pending.'
      : ' The old password is still the current one; the new one is kept as pending and nothing replaced it.'
    : ' The old password is still the current one and nothing was changed.';
  return `${why}${kept}`.slice(0, 600);
}
