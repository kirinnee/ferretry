import {
  type AccountList,
  type ForgottenEdge,
  PageClosedNoticeSchema,
  PageNoticeSchema,
  type PageNotice,
  SIGNED_IN_NOTICE_MAX_AGE_MS,
  SavedFillNoticeSchema,
  type SavedFillNotice,
  SignedInNoticeSchema,
  type SignedInNotice,
  noticePageIdentity,
  placeKeys,
} from '../../contract/routes/index.ts';
import type { NoticedEdge } from './identity-links.ts';

/** A delivery waits at most five minutes for that same page to move on. */
const NOTICE_WINDOW_MS = 5 * 60_000;
const MAX_FILLS = 64;
type Listing = Pick<AccountList, 'accounts' | 'signIns'>;
export type Fill = SavedFillNotice;

export interface NoticeInput {
  readonly notice: PageNotice;
  readonly fills: readonly Fill[];
  readonly list: Listing;
}

/**
 * Only the page the Vault actually typed into can spend a delivery. Neither another page in the SAME identity nor
 * an identity that once visited the host can claim it. The exact delivery host selects the account's sign-in.
 * Provider edges return in U7, whose login-page recogniser (browsers challenges/recognise.ts) supplies the signed-in
 * proof. A host trail, an old graph edge or a redirect alone never proves a provider round trip.
 */
export function noticedEdges({ notice, fills, list }: NoticeInput): {
  readonly edges: readonly NoticedEdge[];
  readonly spent: readonly Fill[];
} {
  const edges: NoticedEdge[] = [];
  const spent: Fill[] = [];
  if (!notice.moved) return { edges, spent };
  for (const fill of fills) {
    if (
      fill.lifetime !== notice.lifetime ||
      fill.page !== notice.page ||
      noticePageIdentity(fill.page) !== notice.identity
    )
      continue;
    const age = Date.parse(notice.at) - Date.parse(fill.at);
    if (age < 0 || age > NOTICE_WINDOW_MS || !notice.trail.includes(fill.host)) continue;
    for (const signIn of list.signIns)
      if (
        signIn.account === fill.account &&
        signIn.place.kind === 'site' &&
        placeKeys(signIn.place).includes(fill.host)
      ) {
        if (!edges.some(edge => edge.signIn === signIn.id))
          edges.push({ signIn: signIn.id, identity: notice.identity, how: 'filled' });
        if (!spent.includes(fill)) spent.push(fill);
      }
  }
  return { edges, spent };
}

/**
 * The sign-ins a saved account's signed-in report proves: the account's sign-ins at the host (a site place that covers it),
 * in the identity the page belongs to. A page of another identity gives an edge in THAT identity only.
 */
export function signedInEdges(notice: SignedInNotice, list: Listing): readonly NoticedEdge[] {
  const identity = noticePageIdentity(notice.page);
  return list.signIns
    .filter(
      signIn =>
        signIn.account === notice.account &&
        signIn.place.kind === 'site' &&
        placeKeys(signIn.place).includes(notice.host),
    )
    .map(signIn => ({ signIn: signIn.id, identity, how: 'filled' as const }));
}

export interface IdentityObserverDeps {
  /** `record` answers the forgotten pairs it did not take: the owner is asked about each (`relink`). */
  readonly links: { record(edges: readonly NoticedEdge[]): Promise<readonly ForgottenEdge[]> };
  readonly relink?: {
    ask(held: readonly ForgottenEdge[], hostsOf: (signIn: ForgottenEdge['signIn']) => readonly string[]): Promise<void>;
  };
  readonly accounts: { list(): Promise<Listing> };
  readonly nowMs: () => number;
}

/** Page-bound successful deliveries, keys/hosts/times only. Value lookup never reaches this memory. */
export class IdentityObserver {
  #fills: Fill[] = [];
  /** Pages the Vault typed a saved login into that then moved on to a site: the proof a page is signed in there. */
  #signedIn = new Map<
    string,
    { readonly lifetime: string; readonly identity: string; readonly hosts: readonly string[]; readonly at: number }
  >();

  constructor(private readonly deps: IdentityObserverDeps) {}

  /**
   * Whether this page was seen SIGNED IN at `host`: a saved login was delivered into it and the page then moved on,
   * recently, in this identity, and `host` is where it moved on to or where it landed after that (a sign-in through a
   * provider is typed at the provider and ends back at the site). A page that merely shows no login control is not proof.
   * Hosts and keys only.
   */
  signedIn(ask: {
    readonly page: string;
    readonly identity: string;
    readonly host: string;
    /** Only a mark made at or after this instant (ms) counts: proof from before the asker began is no proof. */
    readonly since: number;
  }): boolean {
    const seen = this.#signedIn.get(ask.page);
    return (
      seen !== undefined &&
      seen.identity === ask.identity &&
      seen.hosts.includes(ask.host) &&
      seen.at >= ask.since &&
      this.deps.nowMs() - seen.at <= NOTICE_WINDOW_MS
    );
  }

  /** A login wall showed on this page at this site: it is signed out, so an earlier "signed in" mark is forgotten. */
  walled(ask: { readonly page: string; readonly identity: string; readonly host: string }): void {
    const seen = this.#signedIn.get(ask.page);
    if (seen?.identity === ask.identity && seen.hosts.includes(ask.host)) this.#signedIn.delete(ask.page);
  }

  /**
   * A delivery spent by this notice marks the page. A LATER move of the same page (same lifetime, same identity) adds the host
   * it landed on to that mark, so the site a provider sign-in ends at is covered; it never makes a mark of its own.
   */
  #markSignedIn(notice: PageNotice, spent: boolean, now: number): void {
    const seen = this.#signedIn.get(notice.page);
    if (spent) {
      const hosts = seen?.lifetime === notice.lifetime && seen.identity === notice.identity ? seen.hosts : [];
      this.#signedIn.set(notice.page, {
        lifetime: notice.lifetime,
        identity: notice.identity,
        hosts: hosts.includes(notice.host) ? hosts : [...hosts, notice.host],
        at: now,
      });
      return;
    }
    if (!notice.moved || seen?.lifetime !== notice.lifetime || seen.identity !== notice.identity) return;
    if (seen.hosts.includes(notice.host)) return;
    this.#signedIn.set(notice.page, { ...seen, hosts: [...seen.hosts, notice.host].slice(-8) });
  }

  /** A run that worked and saved its account: the page is signed in at the host; edges as a filled page's, no move awaited. */
  async #signedInReport(notice: SignedInNotice): Promise<void> {
    const now = this.deps.nowMs();
    const age = now - Date.parse(notice.at);
    if (age < 0 || age > SIGNED_IN_NOTICE_MAX_AGE_MS) return;
    const list = await this.deps.accounts.list();
    const edges = signedInEdges(notice, list);
    const identity = noticePageIdentity(notice.page);
    const seen = this.#signedIn.get(notice.page);
    const hosts = seen?.lifetime === notice.lifetime && seen.identity === identity ? seen.hosts : [];
    this.#signedIn.set(notice.page, {
      lifetime: notice.lifetime,
      identity,
      hosts: hosts.includes(notice.host) ? hosts : [...hosts, notice.host].slice(-8),
      at: now,
    });
    const held = await this.deps.links.record(edges);
    if (held.length > 0) await this.deps.relink?.ask(held, () => [notice.host]);
  }

  async noticed(report: unknown): Promise<void> {
    const closed = PageClosedNoticeSchema.safeParse(report);
    if (closed.success) {
      this.#signedIn.delete(closed.data.page);
      this.#fills = this.#fills.filter(
        fill => fill.page !== closed.data.page || fill.lifetime !== closed.data.lifetime,
      );
      return;
    }
    const signedIn = SignedInNoticeSchema.safeParse(report);
    if (signedIn.success) return await this.#signedInReport(signedIn.data);
    const delivered = SavedFillNoticeSchema.safeParse(report);
    const parsed = delivered.success ? undefined : PageNoticeSchema.safeParse(report);
    if (!delivered.success && !parsed?.success) throw new Error('that is not a page notice Accounts reads');
    const now = this.deps.nowMs();
    const fresh = (at: string): boolean => now - Date.parse(at) >= 0 && now - Date.parse(at) <= NOTICE_WINDOW_MS;
    this.#fills = this.#fills.filter(fill => fresh(fill.at));
    if (delivered.success) {
      if (fresh(delivered.data.at))
        this.#fills = [
          ...this.#fills.filter(fill => fill.page !== delivered.data.page || fill.lifetime !== delivered.data.lifetime),
          delivered.data,
        ].slice(-MAX_FILLS);
      return;
    }
    if (!parsed?.success || !fresh(parsed.data.at)) return;
    const fills = this.#fills;
    const list = await this.deps.accounts.list();
    const { edges, spent } = noticedEdges({
      notice: parsed.data,
      // A close during the read cancels old evidence; a replacement delivery cannot belong to this earlier notice.
      fills: fills.filter(fill => this.#fills.includes(fill)),
      list,
    });
    this.#fills = this.#fills.filter(fill => !spent.includes(fill));
    this.#markSignedIn(parsed.data, spent.length > 0, now);
    const held = await this.deps.links.record(edges);
    if (held.length > 0)
      await this.deps.relink?.ask(held, signIn => {
        const row = list.signIns.find(each => each.id === signIn);
        return spent
          .filter(fill => row !== undefined && fill.account === row.account && placeKeys(row.place).includes(fill.host))
          .map(fill => fill.host);
      });
  }
}
