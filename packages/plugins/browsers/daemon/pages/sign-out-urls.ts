/**
 * KNOWN SIGN-OUT ADDRESSES, BLOCKED IN A FERRET'S PAGES (owner ruling 17 Dec: "no agent may sign out").
 *
 * A browser profile is shared: every ferret in it uses the same logins, so one ferret that signs out signs out all of
 * them. Ferretry's own tools never press a sign-out. This is the second layer: a small, data-driven table of each site's
 * sign-out address, which the browser REFUSES in every page a ferret holds (a typed address, a link, a redirect, a form
 * post: DevTools' own URL block, so nothing is fetched). The owner's sign-in window is a different Chrome and is never
 * touched by this.
 *
 * DECLARED GAP. This is an address list, not a guarantee: a sign-out done by page script (an API call to an address
 * not listed, `localStorage` or a cookie cleared by the page), a "sign out everywhere" in a site's settings, and any site
 * not in the table are not stopped. A sign-out that gets through is healed at the login wall (W1-4). A person driving a
 * ferret's page by hand hits the same block: they sign out in the sign-in window.
 *
 * Adding a site is one row; the unit test walks the table and proves each row's address is matched and refused.
 */

/** One site's sign-out addresses: the exact host and the exact paths (case-folded, a trailing `/` ignored). */
export interface SignOutSite {
  readonly site: string;
  readonly host: string;
  readonly paths: readonly string[];
}

export const SIGN_OUT_SITES: readonly SignOutSite[] = [
  { site: 'GitHub', host: 'github.com', paths: ['/logout'] },
  { site: 'GitLab', host: 'gitlab.com', paths: ['/users/sign_out'] },
  { site: 'Google', host: 'accounts.google.com', paths: ['/Logout', '/logout', '/SignOutOptions'] },
  { site: 'Google', host: 'www.google.com', paths: ['/accounts/Logout'] },
  {
    site: 'Microsoft',
    host: 'login.microsoftonline.com',
    paths: ['/common/oauth2/logout', '/common/oauth2/v2.0/logout'],
  },
  { site: 'Microsoft', host: 'login.live.com', paths: ['/logout.srf'] },
  { site: 'Atlassian', host: 'id.atlassian.com', paths: ['/logout'] },
  { site: 'Amazon', host: 'www.amazon.com', paths: ['/gp/flex/sign-out.html'] },
  { site: 'Facebook', host: 'www.facebook.com', paths: ['/logout.php'] },
  { site: 'LinkedIn', host: 'www.linkedin.com', paths: ['/m/logout'] },
  { site: 'X', host: 'x.com', paths: ['/logout'] },
  { site: 'Reddit', host: 'www.reddit.com', paths: ['/logout'] },
  { site: 'Dropbox', host: 'www.dropbox.com', paths: ['/logout'] },
];

const trimmed = (path: string): string => (path.length > 1 ? path.replace(/\/+$/u, '') : path).toLowerCase();

/** The site whose sign-out address `address` is, or `undefined` for any other address (and any that is not a web address). */
export function signOutSiteOf(address: string): string | undefined {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
  const path = trimmed(url.pathname);
  return SIGN_OUT_SITES.find(
    entry => entry.host === url.hostname.toLowerCase() && entry.paths.some(each => trimmed(each) === path),
  )?.site;
}

/** The sentence a tool is refused with: names the site and what to do instead, and nothing the page said. */
export function signOutRefusal(site: string): string {
  return `Refused: that address signs out of ${site}. The browser profile is shared, so a sign-out would sign out every ferret using it; ferrets may not sign out. If the sign-out is the point, ask the owner.`;
}

/**
 * The URL patterns DevTools' `Network.setBlockedURLs` takes for the table: one per row path in each spelling a request can
 * carry (with and without a trailing `/`, with a query). `*` is the only wildcard it knows.
 */
export function signOutBlockPatterns(sites: readonly SignOutSite[] = SIGN_OUT_SITES): readonly string[] {
  return sites.flatMap(entry =>
    entry.paths.flatMap(path => {
      const base = `*://${entry.host}${path.replace(/\/+$/u, '')}`;
      return [base, `${base}/`, `${base}?*`, `${base}/?*`];
    }),
  );
}
