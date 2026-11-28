import { identityOfPageId } from '../../pages/page-id.ts';

/**
 * WHERE EACH PAGE HAS BEEN, as hosts, told on to whoever learns which browser identity a sign-in lives in (W-124 U6).
 *
 * After an act on a page the agent tools know the page's address. This keeps, per page and in memory only, the last few
 * DISTINCT consecutive hosts its top frame was seen on (`site → provider → site` is what a "Sign in with…" looks like)
 * and tells {@link HostTrailReport} when the page moved: the host changed, or the address did. What it tells is the
 * identity's key (the page id's own prefix), the host, the trail of hosts and a time. NEVER an address's path, query or
 * fragment (a token can ride in any of them), a title, a value or a page's text, and never which ferret or session. It
 * decides nothing; whether a trail proves a sign-in is Accounts' call.
 */

const MAX_HOSTS = 8;
const MAX_PAGES = 64;

/** What is told on: the shape Accounts parses (`PageNoticeSchema`), spelled here because a plugin does not import another's contract. */
export interface HostLandingReport {
  readonly page: string;
  readonly lifetime: string;
  readonly identity: string;
  readonly host: string;
  readonly trail: readonly string[];
  readonly moved: boolean;
  readonly at: string;
}

/** A worker-local page id can be reused after exit. Its pending evidence ends with that page. */
export type HostTrailReport =
  | HostLandingReport
  | {
      readonly page: string;
      readonly lifetime: string;
      readonly identity: string;
      readonly closed: true;
      readonly at: string;
    };

interface Seen {
  readonly lifetime: string;
  /** `origin + path`, never told on: only whether it changed. */
  address: string;
  trail: string[];
}

/** The address with its query and fragment dropped, and its host, or `undefined` when it is not a web address. */
function placeOf(url: string | undefined): { readonly host: string; readonly address: string } | undefined {
  if (url === undefined) return undefined;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
    return { host: parsed.host.toLowerCase(), address: `${parsed.origin}${parsed.pathname}` };
  } catch {
    return undefined;
  }
}

export class HostTrail {
  private readonly pages = new Map<string, Seen>();

  constructor(
    private readonly tell: (report: HostTrailReport) => void,
    private readonly now: () => string,
  ) {}

  /** The agent tools saw page `pageId` at `url` after an act. Tells on only when the page moved. */
  landed(pageId: string, url: string | undefined, lifetime: string): void {
    const place = placeOf(url);
    if (place === undefined) return;
    const previous = this.pages.get(pageId);
    const before = previous?.lifetime === lifetime ? previous : undefined;
    const trail = before?.trail ?? [];
    const hostMoved = trail.at(-1) !== place.host;
    const moved = before !== undefined && (hostMoved || before.address !== place.address);
    this.pages.delete(pageId);
    this.pages.set(pageId, {
      lifetime,
      address: place.address,
      trail: (hostMoved ? [...trail, place.host] : trail).slice(-MAX_HOSTS),
    });
    while (this.pages.size > MAX_PAGES) this.pages.delete(this.pages.keys().next().value as string);
    if (!hostMoved && !moved) return;
    // A first sight is told as it is (so another identity's page on this host is known), but it has not moved.
    this.tell({
      page: pageId,
      lifetime,
      identity: identityOfPageId(pageId),
      host: place.host,
      trail: this.pages.get(pageId)?.trail ?? [place.host],
      moved,
      at: this.now(),
    });
  }

  /** A page closed: its trail is gone with it. */
  closed(pageId: string, lifetime = this.pages.get(pageId)?.lifetime): void {
    if (this.pages.get(pageId)?.lifetime === lifetime) this.pages.delete(pageId);
    if (lifetime === undefined) return;
    this.tell({ page: pageId, lifetime, identity: identityOfPageId(pageId), closed: true, at: this.now() });
  }
}
