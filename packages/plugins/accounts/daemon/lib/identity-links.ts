import {
  type AccountList,
  type ForgottenEdge,
  IDENTITY_LINK_WHY_MAX_LENGTH,
  type IdentityLink,
  type IdentityLinkRow,
  type IdentityLinkProposal,
  type IdentityLinksDocument,
  MAX_IDENTITY_LINK_PROPOSALS,
  MAX_IDENTITY_LINKS,
  type SignInId,
} from '../../contract/routes/index.ts';

/** The graph's one document, read and written whole. A damaged file raises; it is never read as empty. */
export interface IdentityLinksStore {
  read(): Promise<IdentityLinksDocument>;
  write(document: IdentityLinksDocument): Promise<void>;
}

/** What a ferret's "S lives in I" came to. `known`: the graph already has that edge, so nothing was filed. */
export type IdentityLinkFiled = 'pending' | 'known';

/** A refusal in words the ferret can act on. */
export class IdentityLinkError extends Error {
  constructor(
    readonly code: 'not_found' | 'capacity' | 'unavailable',
    message: string,
  ) {
    super(message);
    this.name = 'IdentityLinkError';
  }
}

const flat = (text: string): string => {
  const line = text
    .replaceAll(/[\p{Cc}\p{Cf}]+/gu, ' ')
    .replaceAll(/\s+/gu, ' ')
    .trim();
  return line.length <= IDENTITY_LINK_WHY_MAX_LENGTH ? line : `${line.slice(0, IDENTITY_LINK_WHY_MAX_LENGTH - 1)}…`;
};

/**
 * Files a ferret's proposal in the document: pure. An edge the graph already holds files nothing; an older proposal
 * for the same sign-in and identity is replaced (one pending per pair); the list is capped. A proposal is not an
 * edge: the graph's functions read `links` only.
 */
export function withProposal(
  document: IdentityLinksDocument,
  proposal: IdentityLinkProposal,
): { readonly document: IdentityLinksDocument; readonly filed: IdentityLinkFiled } {
  if (document.links.some(link => link.signIn === proposal.signIn && link.identity === proposal.identity))
    return { document, filed: 'known' };
  const others = document.proposals.filter(
    each => !(each.signIn === proposal.signIn && each.identity === proposal.identity),
  );
  if (others.length >= MAX_IDENTITY_LINK_PROPOSALS)
    throw new IdentityLinkError('capacity', 'Too many proposals are waiting for the owner; do not file more.');
  return { document: { ...document, proposals: [...others, proposal] }, filed: 'pending' };
}

/**
 * Takes one edge out of the document and writes it down as FORGOTTEN: pure. A forgotten edge is not noticed again
 * (`withEdges`); only the owner's yes (`withRelinked`) brings it back. It is the ONLY thing taken: no sign-in, no
 * account, no proposal and no login in any browser profile is touched. `removed` is false when there was no such
 * edge (forgetting twice is not an error, and writes nothing).
 */
export function withoutEdge(
  document: IdentityLinksDocument,
  signIn: SignInId,
  identity: string,
  at: IdentityLink['seenAt'],
): { readonly document: IdentityLinksDocument; readonly removed: boolean } {
  const links = document.links.filter(link => !(link.signIn === signIn && link.identity === identity));
  if (links.length === document.links.length) return { document, removed: false };
  const others = (document.forgotten ?? []).filter(each => !(each.signIn === signIn && each.identity === identity));
  if (others.length >= MAX_IDENTITY_LINKS)
    throw new IdentityLinkError(
      'capacity',
      'The forgotten-link list is full. Link an old pair again in Accounts before forgetting another. Nothing was changed.',
    );
  const forgotten = [...others, { signIn, identity, forgottenAt: at }];
  return { document: { ...document, links, forgotten }, removed: true };
}

/** The forgotten record for one pair, if the owner forgot it. */
const forgottenEdge = (
  document: Pick<IdentityLinksDocument, 'forgotten'>,
  signIn: SignInId,
  identity: string,
): ForgottenEdge | undefined =>
  (document.forgotten ?? []).find(each => each.signIn === signIn && each.identity === identity);

/**
 * The owner said yes: the pair is no longer forgotten and is an edge the owner vouched for (`how: 'owner'`): pure.
 * A full list drops its oldest edge that is not the owner's, as a noticed one does.
 */
function withRelinked(
  document: IdentityLinksDocument,
  signIn: SignInId,
  identity: string,
  at: IdentityLink['seenAt'],
): IdentityLinksDocument {
  const forgotten = (document.forgotten ?? []).filter(each => !(each.signIn === signIn && each.identity === identity));
  let links = document.links.filter(link => !(link.signIn === signIn && link.identity === identity));
  if (links.length >= MAX_IDENTITY_LINKS) {
    const oldest = links.filter(link => link.how !== 'owner').sort((a, b) => a.seenAt.localeCompare(b.seenAt))[0];
    if (oldest === undefined)
      throw new IdentityLinkError(
        'capacity',
        'The identity-link list is full of links you chose. Forget one before linking another. This pair stays forgotten.',
      );
    links = links.filter(link => link !== oldest);
  }
  return { ...document, links: [...links, { signIn, identity, seenAt: at, how: 'owner' }], forgotten };
}

/**
 * The edges as the owner reads them: each joined to its sign-in's account, place and provider, in a fixed order
 * (identity, then sign-in). An edge whose sign-in or account is gone is left out of the view, not out of the file:
 * it names nothing a screen could show. Names, places, keys and times only.
 */
export function identityLinkRows(
  links: readonly IdentityLink[],
  list: Pick<AccountList, 'accounts' | 'signIns'>,
): readonly IdentityLinkRow[] {
  const rows: IdentityLinkRow[] = [];
  for (const link of links) {
    const signIn = list.signIns.find(each => each.id === link.signIn);
    const account = list.accounts.find(each => each.id === signIn?.account);
    if (signIn === undefined || account === undefined) continue;
    rows.push({
      signIn: link.signIn,
      account: { id: account.id, label: account.label },
      place: signIn.place,
      identity: link.identity,
      seenAt: link.seenAt,
      how: link.how,
      ...(link.lastSeenSignedOut === undefined ? {} : { lastSeenSignedOut: link.lastSeenSignedOut }),
      ...(signIn.via === undefined ? {} : { via: signIn.via.account }),
    });
  }
  return rows.sort(
    (a, b) =>
      (a.identity < b.identity ? -1 : a.identity > b.identity ? 1 : 0) ||
      (a.signIn < b.signIn ? -1 : a.signIn > b.signIn ? 1 : 0),
  );
}

/** What Accounts NOTICED: sign-in `signIn` is live in `identity`, and how it came to know. */
export interface NoticedEdge {
  readonly signIn: SignInId;
  readonly identity: string;
  readonly how: Exclude<IdentityLink['how'], 'owner'>;
}

/** The order edges are known in: a round trip through the provider says more than a fill, and the owner's word most. */
const STRENGTH: Readonly<Record<IdentityLink['how'], number>> = { filled: 0, 'provider-round-trip': 1, owner: 2 };

/**
 * Takes noticed edges into the document: pure. An edge the graph holds is seen again (its time moves up; how it is known
 * only gets stronger, and `lastSeenSignedOut` is U7's to set, so it is kept). A new one is added; a full list drops its
 * oldest edge that is not the owner's. A proposal for a pair that is now an edge is no longer waiting. An edge the
 * owner forgot is NOT taken: it waits for the owner's yes.
 */
export function withEdges(
  document: IdentityLinksDocument,
  edges: readonly NoticedEdge[],
  at: IdentityLink['seenAt'],
): IdentityLinksDocument {
  let links = [...document.links];
  for (const edge of edges) {
    // A forgotten link stays forgotten: only the owner's yes brings it back (`withRelinked`).
    if (forgottenEdge(document, edge.signIn, edge.identity) !== undefined) continue;
    const index = links.findIndex(link => link.signIn === edge.signIn && link.identity === edge.identity);
    const known = links[index];
    if (known !== undefined) {
      links[index] = { ...known, seenAt: at, how: STRENGTH[edge.how] > STRENGTH[known.how] ? edge.how : known.how };
      continue;
    }
    if (links.length >= MAX_IDENTITY_LINKS) {
      const oldest = links.filter(link => link.how !== 'owner').sort((a, b) => a.seenAt.localeCompare(b.seenAt))[0];
      if (oldest === undefined) continue;
      links = links.filter(link => link !== oldest);
    }
    links.push({ signIn: edge.signIn, identity: edge.identity, seenAt: at, how: edge.how });
  }
  const proposals = document.proposals.filter(
    each =>
      !edges.some(
        edge =>
          edge.signIn === each.signIn &&
          edge.identity === each.identity &&
          forgottenEdge(document, edge.signIn, edge.identity) === undefined,
      ),
  );
  return { ...document, links, proposals };
}

export interface IdentityLinksDeps {
  readonly store: IdentityLinksStore;
  /** The sign-ins that exist (a proposal names one that does). */
  readonly accounts: { listing(): Promise<{ readonly signIns: readonly { readonly id: SignInId }[] }> };
  readonly clock: { now(): string };
  /** The vault redactor, over the ferret's reason. */
  readonly redact: (text: string) => Promise<string>;
}

/** The graph's edges for readers (`account_hint`) and a ferret's proposals. One write at a time. */
export class IdentityLinks {
  #writing: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: IdentityLinksDeps) {}

  async links(): Promise<readonly IdentityLink[]> {
    return (await this.deps.store.read()).links;
  }

  /** The held pairs, for the owner's Accounts panel and stale-ask checks. Never writes. */
  async forgotten(): Promise<readonly ForgottenEdge[]> {
    return (await this.deps.store.read()).forgotten ?? [];
  }

  /** Forgets one edge, in the same one-at-a-time order as a write. False: there was no such edge. */
  async forget(signIn: SignInId, identity: string): Promise<boolean> {
    const run = async (): Promise<boolean> => {
      const taken = withoutEdge(
        await this.deps.store.read(),
        signIn,
        identity,
        this.deps.clock.now() as IdentityLink['seenAt'],
      );
      if (taken.removed) await this.deps.store.write(taken.document);
      return taken.removed;
    };
    const next = this.#writing.then(run, run);
    this.#writing = next.catch(() => undefined);
    return await next;
  }

  /**
   * Records what Accounts noticed, in the same one-at-a-time order as a proposal. Nothing changed, nothing written.
   * Answers the forgotten pairs it did NOT take, so the caller can ask the owner about each.
   */
  async record(edges: readonly NoticedEdge[]): Promise<readonly ForgottenEdge[]> {
    if (edges.length === 0) return [];
    const run = async (): Promise<readonly ForgottenEdge[]> => {
      const document = await this.deps.store.read();
      const held = edges.flatMap(edge => forgottenEdge(document, edge.signIn, edge.identity) ?? []);
      await this.deps.store.write(withEdges(document, edges, this.deps.clock.now() as IdentityLink['seenAt']));
      return held;
    };
    const next = this.#writing.then(run, run);
    this.#writing = next.catch(() => undefined);
    return await next;
  }

  /** The owner's yes to one forgetting (named by when it was forgotten): the link is back. False: that forgetting is not current. */
  async relink(signIn: SignInId, identity: string, forgottenAt: string): Promise<boolean> {
    const run = async (): Promise<boolean> => {
      const document = await this.deps.store.read();
      if (forgottenEdge(document, signIn, identity)?.forgottenAt !== forgottenAt) return false;
      await this.deps.store.write(
        withRelinked(document, signIn, identity, this.deps.clock.now() as IdentityLink['seenAt']),
      );
      return true;
    };
    const next = this.#writing.then(run, run);
    this.#writing = next.catch(() => undefined);
    return await next;
  }

  async propose(ask: {
    readonly signIn: SignInId;
    readonly identity: string;
    readonly why: string;
  }): Promise<IdentityLinkFiled> {
    const { signIns } = await this.deps.accounts.listing();
    if (!signIns.some(signIn => signIn.id === ask.signIn))
      throw new IdentityLinkError('not_found', 'Name a sign-in that account_hint lists.');
    const why = flat(await this.deps.redact(ask.why));
    const run = async (): Promise<IdentityLinkFiled> => {
      const filed = withProposal(await this.deps.store.read(), {
        signIn: ask.signIn,
        identity: ask.identity,
        why,
        proposedAt: this.deps.clock.now() as IdentityLinkProposal['proposedAt'],
      });
      if (filed.filed === 'pending') await this.deps.store.write(filed.document);
      return filed.filed;
    };
    const next = this.#writing.then(run, run);
    this.#writing = next.catch(() => undefined);
    return await next;
  }
}
