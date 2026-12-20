import {
  type AccountId,
  type AccountList,
  type IdentityAnswer,
  type IdentityLink,
  placeHosts,
  MAX_SIGN_IN_CHAIN,
  type PlaceKey,
  placeWords,
  type SignInChain,
  type SignInChainRefusal,
  type SignInChainResult,
  type SignInId,
  type SignInSummary,
  type SignInTree,
  type SignInTreeNode,
} from '../../contract/routes/index.ts';
import { signInApprovalKey } from '../../contract/sign-in-approval-keys.ts';

/**
 * THE ACCOUNT → BROWSER-IDENTITY GRAPH, as pure functions (W-124 U5). Nothing here reads a store, a clock or a page:
 * the caller hands in the edges ({@link IdentityLink}), the sign-ins and what a page showed, and gets an answer back.
 *
 * - {@link resolveIdentity}: which identity holds the sign-in a host needs, following `method.via` edges to the provider
 *   account that is actually live in one. Two identities never become a silent pick: that is `ambiguous`.
 * - {@link recoveryPlan}: the steps that sign a site back in after a page showed its login. Steps NAME sign-ins and
 *   accounts, never a value; the caller runs each by the existing paths (click, choose, a standing rule, or an owner card).
 *
 * - {@link signInTree} and {@link signInChain} (W1-6): the per-profile tree the owner reads, and the ordered chain (root
 *   first) one login runs, with the nodes that still need a sign-in. {@link chainAsk} keys the ONE approval by the chain's root.
 *
 * A circle in the `via` edges is refused when the sign-in is saved (`accountIndexProblems`); the walk below also keeps
 * the accounts it has passed, so a circle that somehow existed ends the walk instead of the daemon.
 */

type Listing = Pick<AccountList, 'accounts' | 'signIns'>;

/** One way a sign-in reaches an identity: the sign-ins passed through (the first is the site's own) and where it ends. */
interface Route {
  readonly identity: string;
  readonly path: readonly SignInSummary[];
}

const byId = (left: SignInSummary, right: SignInSummary): number =>
  left.id < right.id ? -1 : left.id > right.id ? 1 : 0;

/**
 * The provider sign-in a site sign-in goes through: the one the listing NAMES (`via.signIn`, the provider account's
 * site sign-in), never "any sign-in of that account": a provider account that also signs in at some other site holds
 * its session in that other site's page, which says nothing about the provider's own.
 */
const providerOf = (signIn: SignInSummary, list: Listing): SignInSummary | undefined => {
  const named = signIn.via?.signIn;
  return list.signIns.find(
    other => other.id === named && other.account === signIn.method.via && other.place.kind === 'site',
  );
};

/**
 * Every identity `signIn` lives in. Its own edges first: a round trip through the provider keeps the provider on the
 * path (the page asks the provider's button, not the site's own form), any other edge holds it directly. Else the
 * identities of the provider sign-in it goes through, which only a link on THAT sign-in proves.
 */
function routesOf(
  signIn: SignInSummary,
  links: readonly IdentityLink[],
  list: Listing,
  seen: ReadonlySet<AccountId>,
): Route[] {
  const own = links.filter(link => link.signIn === signIn.id);
  const via = signIn.method.via;
  const provider = via === undefined || seen.has(via) ? undefined : providerOf(signIn, list);
  if (own.length > 0)
    return own.map(link => ({
      identity: link.identity,
      path: link.how === 'provider-round-trip' && provider !== undefined ? [signIn, provider] : [signIn],
    }));
  if (via === undefined || provider === undefined) return [];
  return routesOf(provider, links, list, new Set([...seen, via])).map(route => ({
    ...route,
    path: [signIn, ...route.path],
  }));
}

/** The routes of every sign-in at `host`, grouped by identity (each group in sign-in id order). */
function routesFor(
  links: readonly IdentityLink[],
  list: Listing,
  host: PlaceKey,
): ReadonlyMap<string, readonly Route[]> {
  const found = new Map<string, Route[]>();
  for (const signIn of list.signIns.filter(each => placeHosts(each.place).includes(host)).sort(byId))
    for (const route of routesOf(signIn, links, list, new Set([signIn.account])))
      found.set(route.identity, [...(found.get(route.identity) ?? []), route]);
  return found;
}

/** The identity a site's sign-in lives in: one (with the provider accounts it passes through), several, or none. */
export type Resolution = IdentityAnswer | { readonly none: true };

export function resolveIdentity(links: readonly IdentityLink[], list: Listing, host: PlaceKey): Resolution {
  const found = routesFor(links, list, host);
  const identities = [...found.keys()].sort();
  const [first, second] = identities;
  if (first === undefined) return { none: true };
  if (second !== undefined) return { ambiguous: identities };
  const routes = found.get(first) as readonly Route[];
  const accounts = [...new Set(routes.map(route => (route.path[0] as SignInSummary).account))].sort();
  if (routes.length > 1) return { identity: first, ambiguousAccounts: accounts };
  return { identity: first, via: (routes[0] as Route).path.slice(1).map(hop => hop.account) };
}

/** What a page showed, as Browsers reports it. `providerSignedIn`: the provider's own page still holds its session. */
export interface PageFacts {
  readonly providerSignedIn: boolean;
  /** Whether the sign-in to fill has a standing rule that covers it (a password sign-in only). */
  readonly standingRule: boolean;
}

/** One step back in. A step names; it never carries a value. */
export type RecoveryStep =
  | { readonly do: 'click-provider'; readonly provider: AccountId }
  | { readonly do: 'choose-account'; readonly account: AccountId }
  | { readonly do: 'fill'; readonly signIn: SignInId; readonly by: 'standing-rule' }
  | { readonly do: 'ask-owner'; readonly signIn: SignInId };

/** Fill by the existing rule path when one covers the sign-in, else raise the owner's card. */
const fillOrAsk = (signIn: SignInId, facts: PageFacts): RecoveryStep =>
  facts.standingRule ? { do: 'fill', signIn, by: 'standing-rule' } : { do: 'ask-owner', signIn };

/**
 * The steps that sign `host` back in after its page showed a login, in the one identity that holds it. `[]` when there
 * is nothing to say: no identity holds it, or several do, or one identity holds it under several accounts (`resolveIdentity` says `ambiguous` or `ambiguousAccounts`; the owner picks, never us).
 * - A password sign-in held directly: fill it, or ask.
 * - A sign-in through a provider: click the provider's button, then choose its account when the provider is still
 *   signed in, else sign the provider in first (fill it, or ask), which the provider's own page then completes.
 */
export function recoveryPlan(
  links: readonly IdentityLink[],
  list: Listing,
  host: PlaceKey,
  facts: PageFacts,
): readonly RecoveryStep[] {
  const found = routesFor(links, list, host);
  const [only, ...rest] = [...found.values()];
  if (only === undefined || rest.length > 0 || only.length !== 1) return [];
  const { path } = only[0] as Route;
  const [site, provider] = path;
  if (site === undefined) return [];
  if (provider === undefined) return [fillOrAsk(site.id, facts)];
  return [
    { do: 'click-provider', provider: provider.account },
    facts.providerSignedIn ? { do: 'choose-account', account: provider.account } : fillOrAsk(provider.id, facts),
  ];
}

/**
 * Whether the ONE route the graph would sign `host` back in by is the route the owner cleared (W1-14): it lives in
 * `chain.profile`, its first sign-in is `chain.target`, and every provider it goes through is a node of the chain. Anything
 * else is `false`: no route, several, or one that belongs to ANOTHER account than the one chosen. The machine runs the
 * graph's route, so it must stop here rather than act outside what the owner allowed.
 */
export function routeIsCleared(
  links: readonly IdentityLink[],
  list: Listing,
  host: PlaceKey,
  chain: Pick<SignInChain, 'profile' | 'target' | 'nodes'>,
): boolean {
  const [only, ...rest] = [...routesFor(links, list, host).values()];
  if (only === undefined || rest.length > 0 || only.length !== 1) return false;
  const [site, ...providers] = (only[0] as Route).path;
  if ((only[0] as Route).identity !== chain.profile || site?.id !== chain.target) return false;
  return providers.every(provider => chain.nodes.some(node => node.signIn === provider.id));
}

// ── The sign-in tree of one profile (W1-6) ───────────────────────────────────────────────────────────────────────

/** The profile's edge for a sign-in, if it has one. A sign-in is live in a profile once, never twice (`withEdges`). */
const edgeIn = (links: readonly IdentityLink[], signIn: SignInId, profile: string): IdentityLink | undefined =>
  links.find(link => link.signIn === signIn && link.identity === profile);

/** Live: seen in the profile, and not seen signed out since (a later sighting clears the sign-out). */
const isLive = (edge: IdentityLink | undefined): boolean =>
  edge !== undefined && (edge.lastSeenSignedOut === undefined || edge.lastSeenSignedOut < edge.seenAt);

/** Whether `signIn` is live in `profile` now (seen there, and not seen signed out since). */
export const isSignInLive = (links: readonly IdentityLink[], signIn: SignInId, profile: string): boolean =>
  isLive(edgeIn(links, signIn, profile));

const labelOf = (list: Listing, account: AccountId): string =>
  list.accounts.find(each => each.id === account)?.label ?? account;

/** One node, tagged with its account and (through the tree) its profile. */
function nodeOf(
  signIn: SignInSummary,
  parent: SignInSummary | undefined,
  links: readonly IdentityLink[],
  list: Listing,
  profile: string,
): SignInTreeNode {
  const here = edgeIn(links, signIn.id, profile);
  const elsewhere = [
    ...new Set(links.filter(link => link.signIn === signIn.id && link.identity !== profile).map(l => l.identity)),
  ].sort();
  return {
    signIn: signIn.id,
    account: { id: signIn.account, label: labelOf(list, signIn.account) },
    place: signIn.place,
    ...(parent === undefined ? {} : { parent: parent.id }),
    signedIn: isLive(here),
    ...(here === undefined ? {} : { seenAt: here.seenAt }),
    ...(here === undefined && elsewhere.length > 0 ? { elsewhere } : {}),
  };
}

/** The providers above `signIn`, nearest first, ending at the root. Stops at a circle or a provider the listing lacks. */
function ancestorsOf(signIn: SignInSummary, list: Listing): SignInSummary[] {
  const found: SignInSummary[] = [];
  const seen = new Set<AccountId>([signIn.account]);
  for (let at = signIn; at.method.via !== undefined && !seen.has(at.method.via); ) {
    const provider = providerOf(at, list);
    if (provider === undefined) break;
    found.push(provider);
    seen.add(at.method.via);
    at = provider;
  }
  return found;
}

/**
 * The sign-in tree of `profile`: every sign-in the profile holds (an edge), joined by the providers they go through, so
 * a provider the profile has not signed in yet still shows as a node that needs it. Built from the existing links only.
 * A node appears once, in sign-in id order; a root has no parent.
 */
export function signInTree(links: readonly IdentityLink[], list: Listing, profile: string): SignInTree {
  const nodes = new Map<SignInId, SignInTreeNode>();
  for (const held of list.signIns.filter(each => edgeIn(links, each.id, profile) !== undefined)) {
    const chain = [held, ...ancestorsOf(held, list)];
    chain.forEach((signIn, index) => {
      if (!nodes.has(signIn.id)) nodes.set(signIn.id, nodeOf(signIn, chain[index + 1], links, list, profile));
    });
  }
  return {
    profile,
    nodes: [...nodes.values()].sort((a, b) => (a.signIn < b.signIn ? -1 : a.signIn > b.signIn ? 1 : 0)),
  };
}

const refuse = (code: SignInChainRefusal['code'], message: string): SignInChainResult => ({
  ok: false,
  refusal: { code, message },
});

/**
 * The chain a login for `host` runs in `profile`: the site's own sign-in last, each provider it goes through before it,
 * the root first. `needs` lists, root first, what must still run: from the site upward until the first node that is
 * already signed in (it, and everything above it, is skipped). Refused WITH WORDS, never guessed:
 * - no sign-in at the host, or several accounts hold it and none is the one live in the profile;
 * - the `via` links go round in a circle, or a provider has no sign-in of its own on a site;
 * - the chain is longer than the schema allows (`MAX_SIGN_IN_CHAIN`);
 * - a node that must run (in `needs`) is at a site where this profile already has a DIFFERENT account live (one account
 *   per site per profile). An edge held only in ANOTHER profile is never a reason to refuse: it stays `elsewhere`, information.
 */
export function signInChain(
  links: readonly IdentityLink[],
  list: Listing,
  profile: string,
  host: PlaceKey,
): SignInChainResult {
  const atHost = list.signIns.filter(each => placeHosts(each.place).includes(host)).sort(byId);
  if (atHost.length === 0) return refuse('unknown-site', `No account signs in at ${host}. Add one in Accounts first.`);
  const live = atHost.filter(each => isLive(edgeIn(links, each.id, profile)));
  const pool = live.length > 0 ? live : atHost;
  const accounts = [...new Set(pool.map(each => each.account))].sort();
  if (accounts.length > 1)
    return refuse(
      'ambiguous-account',
      `More than one account signs in at ${host} (${accounts.map(each => labelOf(list, each)).join(', ')}) and none is signed in under ${profile}. Pick one; a second account at a site needs its own profile.`,
    );
  const target = pool[0] as SignInSummary;
  const seen = new Set<AccountId>([target.account]);
  const upward: SignInSummary[] = [target];
  for (let at = target; at.method.via !== undefined; ) {
    const via = at.method.via;
    if (seen.has(via)) {
      const loop = upward
        .slice(upward.findIndex(each => each.account === via))
        .map(each => labelOf(list, each.account));
      return refuse(
        'cycle',
        `${loop.join(' signs in through ')} signs in through ${labelOf(list, via)}: that is a circle. A sign-in tree cannot go round in a circle: change one of the "signs in with" links.`,
      );
    }
    if (upward.length >= MAX_SIGN_IN_CHAIN)
      return refuse(
        'too-long',
        `Signing in at ${host} goes through more than ${MAX_SIGN_IN_CHAIN - 1} providers in a row (${upward.map(each => labelOf(list, each.account)).join(' → ')} → …). Shorten the "signs in with" links.`,
      );
    const provider = providerOf(at, list);
    if (provider === undefined)
      return refuse(
        'no-provider',
        `${labelOf(list, at.account)} signs in with ${labelOf(list, via)}, but ${labelOf(list, via)} has no sign-in of its own on a site. Add its own sign-in page in Accounts.`,
      );
    seen.add(via);
    upward.push(provider);
    at = provider;
  }
  const nodes = upward.map((signIn, index) => nodeOf(signIn, upward[index + 1], links, list, profile));
  const needing: SignInId[] = [];
  for (const node of nodes) {
    if (node.signedIn) break;
    needing.push(node.signIn);
  }
  for (const id of needing) {
    const node = nodes.find(each => each.signIn === id) as SignInTreeNode;
    const hosts = placeHosts(node.place);
    const rival = list.signIns
      .filter(each => each.account !== node.account.id && placeHosts(each.place).some(key => hosts.includes(key)))
      .sort(byId)
      .find(each => isLive(edgeIn(links, each.id, profile)));
    if (rival !== undefined)
      return refuse(
        'other-profile',
        `${node.account.label} needs to sign in ${placeWords(node.place)}, but ${profile} is already signed in there as ${labelOf(list, rival.account)}. One account per site per profile: use another profile for ${labelOf(list, target.account)}.`,
      );
  }
  const ordered = [...nodes].reverse();
  const chain: SignInChain = {
    profile,
    root: (ordered[0] as SignInTreeNode).signIn,
    target: target.id,
    nodes: ordered,
    needs: needing.reverse(),
  };
  return { ok: true, chain };
}

/** The ONE approval a chain asks: keyed by its ROOT, covering every node that must run. */
export interface ChainAsk {
  readonly key: string;
  readonly root: SignInId;
  /** What one yes covers, root first. */
  readonly covers: readonly SignInId[];
}

/**
 * The approval for `chain`, or `undefined` when nothing needs a sign-in. The key is the root's, never a child's, so a
 * child on the same tree is the same ask, and a root that expired is one ask however many sites hang off it.
 */
export function chainAsk(chain: SignInChain): ChainAsk | undefined {
  if (chain.needs.length === 0) return undefined;
  return {
    key: signInApprovalKey({ kind: 'sign-in-chain', profile: chain.profile, root: chain.root }),
    root: chain.root,
    covers: chain.needs,
  };
}

/** Every profile's tree (W1-7): one per profile that holds a sign-in, in profile key order. */
export function signInTrees(links: readonly IdentityLink[], list: Listing): readonly SignInTree[] {
  const known = new Set(list.signIns.map(each => each.id));
  const profiles = [...new Set(links.filter(link => known.has(link.signIn)).map(link => link.identity))].sort();
  return profiles.map(profile => signInTree(links, list, profile));
}
