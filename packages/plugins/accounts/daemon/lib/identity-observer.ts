import {
  type AccountId,
  type AccountList,
  type IdentityLink,
  PageNoticeSchema,
  type PageNotice,
  placeKeys,
} from '../../contract/routes/index.ts';
import type { NoticedEdge } from './identity-links.ts';
import { PROVIDER_LOGIN_HOSTS, type ProviderHosts } from './provider-hosts.ts';

/**
 * NOTICING WHICH BROWSER IDENTITY A SIGN-IN LIVES IN (W-124 U6). Browsers REPORTS facts about a page ({@link PageNotice}:
 * keys, hosts and a time); Accounts DECIDES what they mean. Two things are noticed, each as an edge of the identity graph:
 *
 * - FILLED: a saved login of account A was typed (the use boundary tells {@link IdentityObserver.filled}), then a page of
 *   identity I that had been on A's sign-in host moved on (left the host, or its address changed). A's sign-in at that
 *   host lives in I.
 * - PROVIDER ROUND TRIP: a page of identity I went H → provider's login host → H, where H is a site whose sign-in goes
 *   through a provider account G, and G is live in I. The site's sign-in lives in I, through G.
 *
 * It is a NOTICE, never a proof of a session: "the page moved on" is what a login that worked looks like, and so does one
 * that did not (an error page at another address). The graph only ever says where to LOOK; recovery (U7) finds out. A host
 * that two identities both showed around the fill is never put on either (the graph does not pick for the owner).
 * Nothing here holds a value: a fill is remembered as an account id and a time, nothing it typed.
 */

/** How long a fill waits for the page to move on, and how long a host seen in another identity stays "taken". */
const NOTICE_WINDOW_MS = 5 * 60_000;
const MAX_FILLS = 64;
const MAX_RECENT_HOSTS = 64;

type Listing = Pick<AccountList, 'accounts' | 'signIns'>;

/** A saved login that was typed: which account, and when. */
export interface Fill {
  readonly account: AccountId;
  readonly atMs: number;
}

export interface NoticeInput {
  readonly notice: PageNotice;
  /** The fills still waiting for a page to move on. */
  readonly fills: readonly Fill[];
  readonly list: Listing;
  /** The edges the graph holds now. */
  readonly links: readonly IdentityLink[];
  /** Hosts another identity showed within the window: a fill on one of them cannot be told apart. */
  readonly taken: ReadonlySet<string>;
  readonly providerHosts: ProviderHosts;
}

export interface NoticeOutput {
  readonly edges: readonly NoticedEdge[];
  /** The fills an edge came from: they are spent. */
  readonly spent: readonly Fill[];
}

const sitesOf = (list: Listing) => list.signIns.filter(signIn => signIn.place.kind === 'site');

/** What one page report means for the graph, with no clock, store or page: pure. */
export function noticedEdges(input: NoticeInput): NoticeOutput {
  const { notice, fills, list } = input;
  const { identity, trail } = notice;
  const edges: NoticedEdge[] = [];
  const spent: Fill[] = [];
  const add = (edge: NoticedEdge): void => {
    if (!edges.some(have => have.signIn === edge.signIn)) edges.push(edge);
  };

  for (const fill of fills)
    for (const signIn of sitesOf(list).filter(each => each.account === fill.account)) {
      const host = placeKeys(signIn.place).find(key => trail.includes(key));
      if (host === undefined || input.taken.has(host)) continue;
      if (notice.host === host && !notice.moved) continue;
      add({ signIn: signIn.id, identity, how: 'filled' });
      if (!spent.includes(fill)) spent.push(fill);
    }

  const liveAccounts = new Set(
    [...input.links, ...edges.map(edge => ({ ...edge }))]
      .filter(link => link.identity === identity)
      .map(link => list.signIns.find(signIn => signIn.id === link.signIn)?.account),
  );
  const last = trail.length - 1;
  const earlier = trail.slice(0, last).lastIndexOf(notice.host);
  if (earlier >= 0)
    for (const signIn of sitesOf(list).filter(each => placeKeys(each.place).includes(notice.host))) {
      const provider = signIn.method.via;
      const hosts = input.providerHosts[signIn.method.kind] ?? [];
      const through = trail.slice(earlier + 1, last).some(host => hosts.includes(host));
      if (provider !== undefined && through && liveAccounts.has(provider))
        add({ signIn: signIn.id, identity, how: 'provider-round-trip' });
    }
  return { edges, spent };
}

export interface IdentityObserverDeps {
  readonly links: {
    links(): Promise<readonly IdentityLink[]>;
    record(edges: readonly NoticedEdge[]): Promise<void>;
  };
  readonly accounts: { list(): Promise<Listing> };
  readonly nowMs: () => number;
  /** The provider login hosts a round trip is recognised by. Tests inject their own; the default is the real table. */
  readonly providerHosts?: ProviderHosts;
}

/** The memory of saved fills and of which host each identity showed lately, in front of the pure rule. */
export class IdentityObserver {
  #fills: Fill[] = [];
  readonly #recent = new Map<string, Map<string, number>>();

  constructor(private readonly deps: IdentityObserverDeps) {}

  /** A saved login of `account` was typed just now. Only the account and the time are kept. */
  filled(account: AccountId): void {
    this.#fills = [...this.#fills, { account, atMs: this.deps.nowMs() }].slice(-MAX_FILLS);
  }

  /**
   * Browsers reported a page. Anything that is not a notice is refused with a fixed sentence, and a store that cannot
   * write loses the edge, never the report's caller.
   */
  async noticed(report: unknown): Promise<void> {
    const parsed = PageNoticeSchema.safeParse(report);
    if (!parsed.success) throw new Error('that is not a page notice Accounts reads');
    const notice = parsed.data;
    const now = this.deps.nowMs();
    this.#fills = this.#fills.filter(fill => now - fill.atMs <= NOTICE_WINDOW_MS);
    const taken = this.#takenBy(notice.identity, now);
    this.#remember(notice, now);
    const { edges, spent } = noticedEdges({
      notice,
      fills: this.#fills,
      list: await this.deps.accounts.list(),
      links: await this.deps.links.links(),
      taken,
      providerHosts: this.deps.providerHosts ?? PROVIDER_LOGIN_HOSTS,
    });
    this.#fills = this.#fills.filter(fill => !spent.includes(fill));
    await this.deps.links.record(edges);
  }

  #takenBy(identity: string, now: number): ReadonlySet<string> {
    const hosts = new Set<string>();
    for (const [other, seen] of this.#recent)
      if (other !== identity) for (const [host, at] of seen) if (now - at <= NOTICE_WINDOW_MS) hosts.add(host);
    return hosts;
  }

  #remember(notice: PageNotice, now: number): void {
    const seen = new Map(this.#recent.get(notice.identity));
    for (const host of notice.trail) seen.set(host, now);
    this.#recent.set(notice.identity, new Map([...seen].slice(-MAX_RECENT_HOSTS)));
  }
}
